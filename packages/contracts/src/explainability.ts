import { z } from "zod";

export const WhyStackSchema = z.object({
  what: z.string().min(5, "What field must describe the block functionally"),
  why: z.string().min(5, "Why field must describe project-specific intent"),
  whyHere: z.string().min(5, "WhyHere field must justify placement in this layer/file"),
  whyNot: z.string().min(5, "WhyNot field must describe rejected alternative and trade-off"),
  whatBreaks: z.string().min(5, "WhatBreaks field must describe failure mode or invariant broken if changed"),
});
export type WhyStack = z.infer<typeof WhyStackSchema>;

export const ConceptTagSchema = z.object({
  id: z.string(),
  name: z.string(),
  prerequisiteIds: z.array(z.string()).default([]),
});
export type ConceptTag = z.infer<typeof ConceptTagSchema>;

export const EvidenceKindSchema = z.enum(["ast", "test", "runtime", "docs"]);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;

export const EvidenceItemSchema = z.object({
  kind: EvidenceKindSchema,
  ref: z.string().min(1, "Evidence reference must be provided"),
  claim: z.string().min(5, "Evidence claim must specify what assertion is supported"),
});
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const RiskSeveritySchema = z.enum(["low", "medium", "high"]);
export type RiskSeverity = z.infer<typeof RiskSeveritySchema>;

export const RiskItemSchema = z.object({
  severity: RiskSeveritySchema,
  description: z.string().min(5),
  mitigation: z.string().optional(),
});
export type RiskItem = z.infer<typeof RiskItemSchema>;

export const VerificationKindSchema = z.enum(["test", "prediction", "sandbox", "review"]);
export type VerificationKind = z.infer<typeof VerificationKindSchema>;

export const VerificationStepSchema = z.object({
  kind: VerificationKindSchema,
  instruction: z.string().min(5, "Verification instruction must be actionable"),
});
export type VerificationStep = z.infer<typeof VerificationStepSchema>;

export const ConfidenceLevelSchema = z.enum(["low", "medium", "high"]);
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;

export const ConfidenceSchema = z.object({
  level: ConfidenceLevelSchema,
  reasons: z.array(z.string()).min(1, "At least one reason for confidence level must be provided"),
});
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const ExplainabilityContractSchema = z.object({
  taskId: z.string(),
  blockId: z.string(),
  change: z.object({
    files: z.array(z.string()).min(1, "At least one file must be specified in the change"),
    diffHash: z.string().min(1),
    summary: z.string().min(5),
  }),
  whyStack: WhyStackSchema,
  concepts: z.array(ConceptTagSchema),
  assumptions: z.array(z.string()).default([]),
  evidence: z.array(EvidenceItemSchema).min(1, "At least one evidence item is required"),
  risks: z.array(RiskItemSchema).default([]),
  verification: z.array(VerificationStepSchema).min(1, "At least one verification step is required"),
  confidence: ConfidenceSchema,
});
export type ExplainabilityContract = z.infer<typeof ExplainabilityContractSchema>;
