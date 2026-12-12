import { ACHIEVEMENTS } from "./achievement-catalogue.ts";
export const recognitionCodes = ACHIEVEMENTS.filter(
  (a) => a.category === "running" || a.category === "cycling",
).map((a) => a.id);
export type RecognitionClaim =
  | { disclosure: "generic"; copy: "Shared a fitness milestone" }
  | {
      disclosure: "named";
      code: string;
      name: string;
      category: "run" | "ride";
      threshold: number;
      unit: "runs" | "rides" | "km";
      scope: "Recorded in the selected current Challenge";
    };
/** Both owner previews and public DTOs use the same strict consent bundle. Never cache extra fields. */
export function parseRecognitionClaim(value: Record<string, unknown>): RecognitionClaim {
  if (value["disclosure"] === "generic" && value["copy"] === "Shared a fitness milestone")
    return { disclosure: "generic", copy: "Shared a fitness milestone" };
  const d = ACHIEVEMENTS.find(
    (a) => a.id === value["code"] && (a.category === "running" || a.category === "cycling"),
  );
  if (
    value["disclosure"] !== "named" ||
    !d ||
    value["name"] !== d.name ||
    value["threshold"] !== d.threshold ||
    value["unit"] !== d.unit ||
    value["category"] !== (d.category === "running" ? "run" : "ride") ||
    value["scope"] !== "Recorded in the selected current Challenge"
  )
    throw new Error("Recognition could not be verified.");
  return {
    disclosure: "named",
    code: d.id,
    name: d.name,
    category: d.category === "running" ? "run" : "ride",
    threshold: d.threshold,
    unit: d.unit as "runs" | "rides" | "km",
    scope: "Recorded in the selected current Challenge",
  };
}
