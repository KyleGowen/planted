import type { Metadata } from "next";
import { FieldNotes } from "@/components/field-notes/FieldNotes";
import { AddPlant } from "@/components/field-notes/AddPlant";
import "./add-plant.css";

export const metadata: Metadata = { title: "Add a plant · Planted" };

export default function AddPlantPage() {
  return (
    <FieldNotes section="add">
      <AddPlant />
    </FieldNotes>
  );
}
