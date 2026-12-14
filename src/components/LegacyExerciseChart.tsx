import { format, parseISO } from "date-fns";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { exerciseHistory } from "@/lib/calc";

export function LegacyExerciseChart({ history }: { history: ReturnType<typeof exerciseHistory> }) {
  return (
    <div className="mt-3 h-40">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={history} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
          <CartesianGrid stroke="var(--color-border)" vertical={false} />
          <XAxis
            dataKey="date"
            tickFormatter={(d: string) => format(parseISO(d), "d MMM")}
            tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tick={{ fontSize: 10, fill: "var(--color-muted-foreground)" }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            contentStyle={{
              background: "var(--color-card)",
              border: "1px solid var(--color-border)",
              borderRadius: 12,
              fontSize: 12,
            }}
          />
          <Line
            type="monotone"
            dataKey="weight"
            stroke="var(--color-chart-1)"
            strokeWidth={2}
            dot={false}
            name="Load kg (effective for bodyweight)"
          />
          <Line
            type="monotone"
            dataKey="bestReps"
            stroke="var(--color-chart-2)"
            strokeWidth={2}
            dot={false}
            name="Best reps"
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
