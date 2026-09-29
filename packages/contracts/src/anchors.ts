import { z } from "zod";
import { ExplainabilityContractSchema } from "./explainability.js";

export const PositionSchema = z.object({
  line: z.number().int().nonnegative(),
  character: z.number().int().nonnegative(),
});
export type Position = z.infer<typeof PositionSchema>;

export const RangeSchema = z.object({
  start: PositionSchema,
  end: PositionSchema,
});
export type Range = z.infer<typeof RangeSchema>;

export const AnchorSourceSchema = z.object({
  uri: z.string().min(1),
  start: PositionSchema,
  end: PositionSchema,
  symbol: z.string().optional(),
});
export type AnchorSource = z.infer<typeof AnchorSourceSchema>;

export const AnchorStatusSchema = z.enum(["active", "stale", "needs-review", "archived"]);
export type AnchorStatus = z.infer<typeof AnchorStatusSchema>;

export const KnowledgeAnchorSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  blockId: z.string(),
  source: AnchorSourceSchema,
  content: ExplainabilityContractSchema,
  status: AnchorStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int().positive().default(1),
});
export type KnowledgeAnchor = z.infer<typeof KnowledgeAnchorSchema>;
