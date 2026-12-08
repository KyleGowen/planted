import { FieldNotes } from "@/components/field-notes/FieldNotes";
import { Reminders } from "@/components/field-notes/Reminders";

export default function Page() {
  return (
    <FieldNotes section="reminders">
      <Reminders />
    </FieldNotes>
  );
}
