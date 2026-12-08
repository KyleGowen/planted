import { notFound } from "next/navigation";
import { FieldNotes } from "@/components/field-notes/FieldNotes";
export default async function PlantJournal({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) notFound();
  return <FieldNotes plantId={Number(id)} />;
}
