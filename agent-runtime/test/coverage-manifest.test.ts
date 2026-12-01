import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSyntheticCoverageManifest,
  CoverageManifestSchema,
} from "../src/tools/coverage-manifest.js";

test("synthetic fixture accounts for every expected unit", () => {
  const manifest = buildSyntheticCoverageManifest();

  assert.equal(manifest.totals.expected, manifest.units.length);
  assert.equal(manifest.totals.pages, 2);
  assert.equal(manifest.totals.tables, 1);
  assert.equal(manifest.totals.images, 2);
  assert.equal(manifest.units.filter((unit) => unit.kind === "image").length, 2);
});

test("coverage manifest rejects inconsistent item schemas", () => {
  const manifest = buildSyntheticCoverageManifest();
  const invalid = {
    ...manifest,
    units: [{ ...manifest.units[0], expected: false }],
  };
  assert.equal(CoverageManifestSchema.safeParse(invalid).success, false);
});
