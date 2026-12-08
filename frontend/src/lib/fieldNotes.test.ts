import { describe, expect, it } from "vitest";
import { fileIssue, matchesPlant, plantLabel, requestId } from "./fieldNotes";
const fern = {
  id: 1,
  name: "Fernanda",
  location: "Sunroom",
  genus: "Asplenium",
  species: "nidus",
};
describe("Field Notes helpers", () => {
  it("finds rooms, species, genera and multiword matches with the same query", () => {
    for (const q of ["sunroom", "asPLENium", "nidus", "fernanda sunroom"])
      expect(matchesPlant(fern, q)).toBe(true);
    expect(matchesPlant(fern, "kitchen")).toBe(false);
  });
  it("labels legacy unnamed plants", () => {
    expect(plantLabel({ ...fern, name: null })).toBe("nidus");
  });
  it("makes unique valid v4 keys without the secure-context-only randomUUID method", () => {
    expect(requestId()).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
    expect(requestId()).not.toEqual(requestId());
  });
  it("limits selected media to the API contract", () => {
    expect(
      fileIssue(new File(["x"], "plant.jpg", { type: "image/jpeg" })),
    ).toBeNull();
    expect(
      fileIssue(new File(["x"], "plant.svg", { type: "image/svg+xml" })),
    ).not.toBeNull();
  });
});
