import { z } from "zod";
import { RangeSchema } from "./anchors.js";

export const NodeKindSchema = z.enum(["file", "symbol", "api", "test", "database", "package"]);
export type NodeKind = z.infer<typeof NodeKindSchema>;

export const GraphNodeSchema = z.object({
  id: z.string(),
  kind: NodeKindSchema,
  label: z.string(),
  uri: z.string().optional(),
  range: RangeSchema.optional(),
  metadata: z.record(z.unknown()).default({}),
});
export type GraphNode = z.infer<typeof GraphNodeSchema>;

export const EdgeKindSchema = z.enum([
  "imports",
  "calls",
  "reads",
  "writes",
  "tested-by",
  "renders",
  "configures",
]);
export type EdgeKind = z.infer<typeof EdgeKindSchema>;

export const GraphEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  kind: EdgeKindSchema,
  evidence: z.array(z.string()).default([]),
});
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;
