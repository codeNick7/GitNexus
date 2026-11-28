import type { GraphNode } from 'gitnexus-shared';
import type { KnowledgeGraph } from '../graph/types.js';
import { NODE_TABLES, type NodeTableName } from '../lbug/schema.js';
import { sanitizeUTF8 } from '../lbug/csv-generator.js';

// These layers need a different oracle: folders can outlive their last file,
// derived nodes may be preserved without recomputation, and PDG can be streamed.
const EXCLUDED = new Set<NodeTableName>(['Folder', 'Community', 'Process', 'BasicBlock']);
const WITHOUT_RANGE = new Set<NodeTableName>(['File', 'Route', 'Tool']);

interface IdentityRow {
  id: string;
  name: string | null;
  filePath: string | null;
  startLine?: number | null;
  endLine?: number | null;
}

const storedString = (value: string | undefined): string => sanitizeUTF8(value || '');

const storedIdentityField = (node: GraphNode, field: string): unknown => {
  const value = node.properties[field];
  if (field === 'name' || field === 'filePath') {
    return storedString(value as string | undefined);
  }
  if (node.label === 'Destination') {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }
  return value ?? -1;
};

/**
 * Certify the identity fields used by context/impact/detect_changes, including
 * retained rows. A write-set-only probe misses corruption of an unchanged row.
 * Scan one label at a time, without path/range predicates: a corrupt field must
 * not be able to hide its own row. No multi-label scans (#3139), N+1 ID lookups,
 * source-content copies, or JS row-array materialization. The reader calls the
 * synchronous visitor for each row and releases its cursor before resolving.
 *
 * This certifies node identity, not relationships or native storage internals.
 * Call after COPY/checkpoint and after FTS/embedding/checkpoint, before metadata.
 */
export async function reconcileGraphNodeIdentities(
  graph: KnowledgeGraph,
  readRows: (cypher: string, onRow: (row: IdentityRow) => undefined) => Promise<void>,
  phase: string,
): Promise<{ nodes: number; tables: number }> {
  const expected = new Map<NodeTableName, Map<string, GraphNode>>();
  for (const table of NODE_TABLES) {
    if (!EXCLUDED.has(table)) expected.set(table, new Map());
  }
  for (const node of graph.iterNodes()) {
    const table = expected.get(node.label as NodeTableName);
    if (!table) continue;
    const id = storedString(node.id);
    if (!id || table.has(id)) {
      throw new Error(`Graph identity reconciliation (${phase}): invalid or duplicate ID ${id}`);
    }
    table.set(id, node);
  }

  let nodes = 0;
  for (const [table, remaining] of expected) {
    const fields = WITHOUT_RANGE.has(table)
      ? ['id', 'name', 'filePath']
      : ['id', 'name', 'filePath', 'startLine', 'endLine'];
    const identityFields = fields.slice(1);
    const fail: (detail: string, cause?: unknown) => never = (detail, cause) => {
      throw new Error(
        `Graph identity reconciliation failed (${phase}, ${table}): ${detail}. ` +
          'Freshness was not advanced; run `gitnexus analyze --force` to rebuild the graph.',
        { cause },
      );
    };
    try {
      await readRows(
        `MATCH (n:\`${table}\`) RETURN ${fields.map((f) => `n.${f} AS ${f}`).join(', ')}`,
        (row) => {
          const node = remaining.get(row.id);
          if (!node) throw new Error(`unexpected or duplicate ID ${JSON.stringify(row.id)}`);
          for (const field of identityFields) {
            const wanted = storedIdentityField(node, field);
            const actual =
              field === 'name' || field === 'filePath' ? (row[field] ?? '') : row[field];
            if (actual !== wanted) {
              throw new Error(
                `${row.id}.${field}: expected ${JSON.stringify(wanted)}, read ${JSON.stringify(actual)}`,
              );
            }
          }
          remaining.delete(row.id);
          nodes++;
        },
      );
    } catch (error) {
      fail(
        `could not read identity fields: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
    }
    if (remaining.size) {
      fail(
        `${remaining.size} missing ID(s), including ${JSON.stringify(remaining.keys().next().value)}`,
      );
    }
  }
  return { nodes, tables: expected.size };
}

/** Paths per `IN [...]` list, matching the importer BFS chunking. */
const DRIFT_PROBE_CHUNK_SIZE = 200;

/**
 * The subset of `candidateFiles` whose stored identity rows differ from the
 * new graph's, using the same fields `reconcileGraphNodeIdentities` certifies.
 *
 * An incremental write rewrites only the files in its write set, so a file
 * outside it keeps its stored rows. When those rows are derived from ANOTHER
 * file — a mounted Express route is stored under the router's file but its
 * URL comes from the mount (#4221) — a change to that other file leaves the
 * unchanged file's rows stale, and the post-write reconciliation stops the
 * run. Probing the candidates before the write lets the caller add exactly
 * the drifted ones to the write set.
 *
 * Read before any delete or COPY: the DB holds the previous run's rows.
 * Unlike the certification scan, this probe filters by path; it answers
 * "will these files reconcile", not "is the DB intact".
 */
export async function filesWithIdentityDrift(
  graph: KnowledgeGraph,
  candidateFiles: ReadonlySet<string>,
  readRows: (cypher: string, onRow: (row: IdentityRow) => undefined) => Promise<void>,
  escape: (value: string) => string,
): Promise<Set<string>> {
  const drifted = new Set<string>();
  if (candidateFiles.size === 0) return drifted;
  const expected = new Map<NodeTableName, Map<string, GraphNode>>();
  for (const table of NODE_TABLES) {
    if (!EXCLUDED.has(table)) expected.set(table, new Map());
  }
  for (const node of graph.iterNodes()) {
    const table = expected.get(node.label as NodeTableName);
    const filePath = node.properties.filePath as string | undefined;
    if (!table || filePath === undefined || !candidateFiles.has(filePath)) continue;
    table.set(storedString(node.id), node);
  }
  const paths = [...candidateFiles];
  for (const [table, remaining] of expected) {
    const fields = WITHOUT_RANGE.has(table)
      ? ['id', 'name', 'filePath']
      : ['id', 'name', 'filePath', 'startLine', 'endLine'];
    const identityFields = fields.slice(1);
    for (let i = 0; i < paths.length; i += DRIFT_PROBE_CHUNK_SIZE) {
      const list = paths
        .slice(i, i + DRIFT_PROBE_CHUNK_SIZE)
        .map((p) => `'${escape(p)}'`)
        .join(', ');
      await readRows(
        `MATCH (n:\`${table}\`) WHERE n.filePath IN [${list}] ` +
          `RETURN ${fields.map((f) => `n.${f} AS ${f}`).join(', ')}`,
        (row) => {
          const node = remaining.get(row.id);
          if (!node) {
            if (row.filePath) drifted.add(row.filePath);
            return undefined;
          }
          remaining.delete(row.id);
          for (const field of identityFields) {
            const actual =
              field === 'name' || field === 'filePath' ? (row[field] ?? '') : row[field];
            if (actual !== storedIdentityField(node, field)) {
              drifted.add(node.properties.filePath as string);
              if (row.filePath) drifted.add(row.filePath);
              break;
            }
          }
          return undefined;
        },
      );
    }
    // In the new graph, absent from the DB.
    for (const node of remaining.values()) drifted.add(node.properties.filePath as string);
  }
  return drifted;
}
