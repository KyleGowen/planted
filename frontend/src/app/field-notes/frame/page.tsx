import type { Metadata } from "next";
import { WindowLight } from "@/components/field-notes/WindowLight";

export const metadata: Metadata = { title: "Frame mode · Planted" };

export default function FramePage() {
  return <WindowLight />;
}
