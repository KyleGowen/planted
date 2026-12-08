import type { ReactNode } from "react";
import type { Metadata } from "next";
import { FieldNotesSidebarState } from "@/components/field-notes/FieldNotes";
import "./field-notes.css";
export const metadata: Metadata = {
  title: "Field Notes · Planted",
  description: "A photographic journal of the plants at home.",
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="fn">
      <a href="#journal-content" className="fn-skip">
        Skip to content
      </a>
      <FieldNotesSidebarState>{children}</FieldNotesSidebarState>
    </div>
  );
}
