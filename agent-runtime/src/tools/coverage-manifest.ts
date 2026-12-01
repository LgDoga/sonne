import { createTool } from "@mastra/core/tools";
import { z } from "zod";

export const CoverageManifestSchema = z.object({
  schemaVersion: z.literal(1),
  sourceId: z.string(),
  units: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["page", "table", "image", "sheet", "section"]),
      sourceLocation: z.string(),
      expected: z.literal(true),
    }),
  ),
  totals: z.object({
    expected: z.number().int().nonnegative(),
    pages: z.number().int().nonnegative(),
    tables: z.number().int().nonnegative(),
    images: z.number().int().nonnegative(),
  }),
});

export type CoverageManifest = z.infer<typeof CoverageManifestSchema>;

/**
 * Synthetic inventory used only to prove that the selected local model can
 * call a typed Mastra tool and receive structured output. It is not a file
 * reader and must never be confused with production document coverage.
 */
export function buildSyntheticCoverageManifest(): CoverageManifest {
  const units: CoverageManifest["units"] = [
    { id: "page:1", kind: "page", sourceLocation: "PDF page 1", expected: true },
    { id: "page:2", kind: "page", sourceLocation: "PDF page 2", expected: true },
    { id: "table:sheet-1:A1-C4", kind: "table", sourceLocation: "Workbook / Sheet 1 / A1:C4", expected: true },
    { id: "image:docx:1", kind: "image", sourceLocation: "DOCX / embedded image 1", expected: true },
    { id: "image:docx:2", kind: "image", sourceLocation: "DOCX / embedded image 2", expected: true },
    { id: "section:docx:1", kind: "section", sourceLocation: "DOCX / Heading 1", expected: true },
  ];

  return CoverageManifestSchema.parse({
    schemaVersion: 1,
    sourceId: "synthetic-mixed-document-fixture",
    units,
    totals: {
      expected: units.length,
      pages: units.filter((unit) => unit.kind === "page").length,
      tables: units.filter((unit) => unit.kind === "table").length,
      images: units.filter((unit) => unit.kind === "image").length,
    },
  });
}

export const readCoverageManifestTool = createTool({
  id: "read-coverage-manifest",
  description:
    "Read the complete inventory of expected source units for the synthetic test fixture. Call this tool instead of estimating or guessing counts.",
  inputSchema: z.object({
    scope: z.literal("all"),
  }),
  outputSchema: CoverageManifestSchema,
  execute: async () => buildSyntheticCoverageManifest(),
});
