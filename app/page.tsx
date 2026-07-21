"use client";

import * as React from "react";
import { CalendarIcon } from "lucide-react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Dot,
  Legend,
  Line,
  LineChart,
  ReferenceDot,
  Scatter,
  ScatterChart,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
  XAxis,
  YAxis,
} from "recharts";
import {
  differenceInCalendarDays,
  endOfMonth,
  endOfQuarter,
  format,
  getDay,
  startOfMonth,
  startOfQuarter,
  subDays,
  subMonths,
  subQuarters,
} from "date-fns";
import type { DateRange } from "react-day-picker";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";

const SKILLS = {
  chinese: "Chinese",
  client: "Client",
  chinese_assistant: "Chinese Assistant",
} as const;

type SkillKey = keyof typeof SKILLS;

type DailyTrendRow = {
  callDate: string;
  skill: SkillKey;
  skillLabel: string;
  totalCalls: number;
  abandonedCalls: number;
  callsWithinSla: number;
  avgHandleTimeSeconds: number | null;
  abandonmentRatePct: number;
  slaPct: number;
};

type IntradayTrendRow = DailyTrendRow & {
  timeLabel: string; // HH:MI, 15-minute bucket
};

type ChatTrendRow = {
  callDate: string;
  chatCount: number;
  avgReplySeconds: number | null;
  avgCloseMinutes: number | null;
  replied1MinPct: number | null;
  replied1to5MinPct: number | null;
  repliedOver5MinPct: number | null;
  inboundClientCalls: number;
  cosInboundCalls: number;
  cosAbandonedCalls: number;
  totalOrders: number;
};

// Mirrors lib/trends.ts's CHAT_REQUEST_TYPES — duplicated rather than
// imported since that module pulls in server-only Snowflake code.
const CHAT_REQUEST_TYPES = [
  { key: "menu_update", label: "Menu Update" },
  { key: "item_availability", label: "Item Availability Update" },
  { key: "order_recording", label: "Order Recording Request" },
  { key: "enable_answering_service", label: "Enable Answering Service" },
  { key: "other", label: "Other / General" },
] as const;

type ChatRequestTypeKey = (typeof CHAT_REQUEST_TYPES)[number]["key"];

function dayColor(index: number) {
  const hue = (index * 137.5) % 360;
  return `hsl(${hue} 65% 45%)`;
}

const METRICS = {
  totalCalls: "Call Volume",
  totalHandleTimeSeconds: "Total Handle Time (sec)",
} as const;

type MetricKey = keyof typeof METRICS;

// 100th down to 80th, inclusive — used for both the percentile selector and
// the sensitivity table.
const PERCENTILE_TABLE_VALUES = Array.from({ length: 21 }, (_, i) => 100 - i);

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

// Compressed-workweek shift patterns. Hours/day includes the break — a
// longer shift (e.g. 11h) has more slack to span both a late-morning ramp
// and an evening peak in a single block, instead of needing two separately
// overlapping crews.
const SHIFT_PATTERNS = [
  { key: "4x11", label: "4 days x 11h (105min break)", hours: 11, breakMinutes: 105 },
  { key: "5x9", label: "5 days x 9h (90min break)", hours: 9, breakMinutes: 90 },
  { key: "6x7.5", label: "6 days x 7.5h (75min break)", hours: 7.5, breakMinutes: 75 },
] as const;

type ShiftPatternKey = (typeof SHIFT_PATTERNS)[number]["key"];

const WEEKDAYS: { label: string; value: number }[] = [
  { label: "Mon", value: 1 },
  { label: "Tue", value: 2 },
  { label: "Wed", value: 3 },
  { label: "Thu", value: 4 },
  { label: "Fri", value: 5 },
  { label: "Sat", value: 6 },
  { label: "Sun", value: 0 },
];

// new Date("YYYY-MM-DD") parses as UTC, which can shift the weekday by one
// when the runtime's local timezone isn't UTC. Parse components explicitly
// into local time instead.
function parseISODateLocal(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// Toggle back on to bring the line chart back.
const SHOW_LINE_CHART = false;

function toISODate(d: Date) {
  return format(d, "yyyy-MM-dd");
}

type ScatterTooltipPayloadItem = {
  value?: unknown;
  color?: string;
  payload?: { time?: string; date?: string; fill?: string; headcount?: number; abandonRate?: number };
};

function ScatterTooltipContent({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ScatterTooltipPayloadItem[];
}) {
  if (!active || !payload?.length) return null;

  // Scatter tooltips report one payload entry per axis (x and y); only the
  // numeric one is the actual metric value — the other is the x-axis time.
  const valueItem = payload.find((p) => typeof p.value === "number") ?? payload[0];
  const point = payload[0].payload;
  const day = point?.date;
  const time = point?.time;
  // Points from the headcount/abandon-rate hover-catcher series carry that
  // field and no per-call date — label them as the overlay line rather than
  // a call dot.
  const isHeadcount = typeof point?.headcount === "number" && day == null;
  const isAbandonRate = typeof point?.abandonRate === "number" && day == null;
  const dateLabel = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? format(new Date(day), "EEEE, MMM d, yyyy") : null;
  const swatchColor = isHeadcount
    ? HEADCOUNT_LINE_COLOR
    : isAbandonRate
      ? ABANDON_RATE_LINE_COLOR
      : valueItem.color ?? point?.fill;
  const value = isHeadcount ? point.headcount : isAbandonRate ? point.abandonRate : valueItem.value;
  const label = isHeadcount ? "Headcount projection" : isAbandonRate ? "Abandon rate" : dateLabel;

  return (
    <div className="grid min-w-32 gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <div className="font-medium">
        {label}
        {time ? ` · ${time}` : ""}
      </div>
      <div className="flex items-center gap-1.5">
        <div className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: swatchColor }} />
        <span className="font-mono font-medium tabular-nums text-foreground">
          {typeof value === "number"
            ? isAbandonRate
              ? `${value.toFixed(1)}%`
              : value.toLocaleString()
            : String(value)}
        </span>
      </div>
    </div>
  );
}

// Invisible (but hover-catching) dots along an overlay line so the
// item-triggered tooltip (shared={false}) fires for the line too.
function lineHoverShape(props: unknown) {
  const { cx, cy } = props as { cx?: number; cy?: number };
  if (cx == null || cy == null) return <g />;
  // fill="transparent" is not "painted" under SVG's default pointer-events
  // rule, so the circle would otherwise be invisible to the mouse — force
  // it to receive events regardless of paint, and size it generously since
  // these are the only hit targets for the line (there's no fill to click).
  return <circle cx={cx} cy={cy} r={12} fill="transparent" style={{ pointerEvents: "all" }} />;
}

// amber (sparse) -> red (dense), returned as 0-255 RGB for canvas ImageData.
function heatColorRgb(t: number): [number, number, number] {
  const clamped = Math.min(1, Math.max(0, t));
  const hue = 40 - clamped * 40;
  const lightness = 0.92 - clamped * 0.57;
  const saturation = 0.85;
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) {
    [r, g, b] = [c, x, 0];
  } else {
    [r, g, b] = [x, c, 0];
  }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

// The percentile line uses the heatmap's own "hot" end color, so it reads as
// part of the same visual language instead of an unrelated black line.
const PERCENTILE_LINE_COLOR = `rgb(${heatColorRgb(0.85).join(",")})`;
const HEADCOUNT_LINE_COLOR = "#2563eb";
const ABANDON_RATE_LINE_COLOR = "#9333ea";

function boxBlurPass(src: Float32Array, w: number, h: number, radius: number, horizontal: boolean): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let n = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = horizontal ? x + k : x;
        const yy = horizontal ? y : y + k;
        if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
        sum += src[yy * w + xx];
        n++;
      }
      out[y * w + x] = n > 0 ? sum / n : 0;
    }
  }
  return out;
}

function boxBlur2D(src: Float32Array, w: number, h: number, radius: number, passes: number): Float32Array {
  let data = src;
  for (let p = 0; p < passes; p++) {
    data = boxBlurPass(data, w, h, radius, true);
    data = boxBlurPass(data, w, h, radius, false);
  }
  return data;
}

type ShiftSpec = { shiftIntervals: number; breakIntervals: number };

// Greedy shift-covering heuristic, drawing from a pool of shift patterns that
// can be mixed freely (e.g. some staff on 4x11, others on 5x9) rather than
// everyone using one uniform shift. Each iteration adds whichever (pattern,
// start time) combination relieves the most currently-unmet demand, until
// every interval's demand is covered. Returns the number of agents actually
// on shift (net of their own break) at each interval — a step function that
// only changes at shift boundaries, unlike naively inflating per-interval
// demand by a flat shrinkage percentage.
function computeShiftHeadcount(demand: number[], patterns: ShiftSpec[]): number[] {
  const n = demand.length;
  if (n === 0 || patterns.length === 0) return new Array(n).fill(0);

  const patternInfos = patterns.map(({ shiftIntervals, breakIntervals }) => {
    const effectiveShiftIntervals = Math.min(Math.max(1, shiftIntervals), n);
    const effectiveBreakIntervals = Math.min(Math.max(0, breakIntervals), effectiveShiftIntervals - 1);

    const breakOffsets = new Set<number>();
    const mid = Math.floor(effectiveShiftIntervals / 2);
    const breakStart = Math.max(0, mid - Math.floor(effectiveBreakIntervals / 2));
    for (let i = 0; i < effectiveBreakIntervals; i++) {
      breakOffsets.add(Math.min(effectiveShiftIntervals - 1, breakStart + i));
    }

    const maxStart = n - effectiveShiftIntervals;
    return {
      shiftIntervals: effectiveShiftIntervals,
      breakOffsets,
      maxStart,
      counts: new Array(maxStart + 1).fill(0),
    };
  });

  const remaining = demand.slice();

  const coverageFor = (patternIdx: number, s: number) => {
    const info = patternInfos[patternIdx];
    let sum = 0;
    for (let k = 0; k < info.shiftIntervals; k++) {
      if (info.breakOffsets.has(k)) continue;
      sum += Math.min(1, remaining[s + k]);
    }
    return sum;
  };

  const GUARD_MAX = 8000;
  for (let iter = 0; iter < GUARD_MAX; iter++) {
    let bestPatternIdx = -1;
    let bestS = -1;
    let bestCoverage = 0;

    for (let pIdx = 0; pIdx < patternInfos.length; pIdx++) {
      const info = patternInfos[pIdx];
      for (let s = 0; s <= info.maxStart; s++) {
        const c = coverageFor(pIdx, s);
        if (c > bestCoverage) {
          bestCoverage = c;
          bestPatternIdx = pIdx;
          bestS = s;
        }
      }
    }

    if (bestPatternIdx === -1 || bestCoverage <= 1e-9) break;

    const info = patternInfos[bestPatternIdx];
    info.counts[bestS]++;
    for (let k = 0; k < info.shiftIntervals; k++) {
      if (info.breakOffsets.has(k)) continue;
      remaining[bestS + k] = Math.max(0, remaining[bestS + k] - 1);
    }
  }

  const headcountByIndex = new Array(n).fill(0);
  for (const info of patternInfos) {
    for (let s = 0; s <= info.maxStart; s++) {
      const count = info.counts[s];
      if (count === 0) continue;
      for (let k = 0; k < info.shiftIntervals; k++) {
        if (info.breakOffsets.has(k)) continue;
        headcountByIndex[s + k] += count;
      }
    }
  }

  return headcountByIndex;
}

// Demand curve (percentile of actual workload per interval, inflated by
// "other" shrinkage) -> required headcount per interval, for an arbitrary
// subset of rows. Shared by the main headcount line and the per-weekday
// max-headcount figures shown next to the weekday filter.
function computeHeadcountByTime(
  rows: IntradayTrendRow[],
  percentile: number,
  otherShrinkagePct: number,
  patterns: ShiftSpec[]
): { time: string; headcount: number }[] {
  const byTime = new Map<string, Map<string, number>>(); // time -> day -> total handle time seconds

  for (const r of rows) {
    if (r.avgHandleTimeSeconds == null) continue;
    const byDay = byTime.get(r.timeLabel) ?? new Map<string, number>();
    const workload = r.avgHandleTimeSeconds * r.totalCalls;
    byDay.set(r.callDate, (byDay.get(r.callDate) ?? 0) + workload);
    byTime.set(r.timeLabel, byDay);
  }

  const times = Array.from(byTime.keys()).sort();
  if (times.length === 0) return [];

  const otherShrinkageFactor = 1 - Math.min(95, Math.max(0, otherShrinkagePct)) / 100;

  const demand = times.map((time) => {
    const values = Array.from(byTime.get(time)!.values()).sort((a, b) => a - b);
    const idx = (percentile / 100) * (values.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    const workload = values[lo] + (values[hi] - values[lo]) * (idx - lo);
    const occupiedHeadcount = workload / INTERVAL_SECONDS;
    return occupiedHeadcount / otherShrinkageFactor;
  });

  const headcountByIndex = computeShiftHeadcount(demand, patterns);
  return times.map((time, i) => ({ time, headcount: headcountByIndex[i] }));
}

// Max headcount across each selected weekday's own curve (heaviest selected
// day), mirroring the projection line's basis — used to compare the current
// period's max headcount against the equivalent prior period.
function computeMaxHeadcountAcrossWeekdays(
  rows: IntradayTrendRow[],
  selectedWeekdays: Set<number>,
  percentile: number,
  otherShrinkagePct: number,
  patterns: ShiftSpec[]
): number {
  let max = 0;
  for (const w of WEEKDAYS) {
    if (!selectedWeekdays.has(w.value)) continue;
    const rowsForDay = rows.filter((r) => getDay(parseISODateLocal(r.callDate)) === w.value);
    const dayMax = computeHeadcountByTime(rowsForDay, percentile, otherShrinkagePct, patterns).reduce(
      (m, d) => Math.max(m, d.headcount),
      0
    );
    if (dayMax > max) max = dayMax;
  }
  return max;
}

// Max value of the selected metric across an arbitrary subset of rows —
// used to compute the "no filter" baseline for the y-axis's fixed domain.
// Shared by the current and previous period so their KPI figures are
// computed identically. Daily averages are re-weighted by that day's chat
// count so the period average reflects conversations, not days.
function computeChatKpis(chatRows: ChatTrendRow[]) {
  const chatCount = chatRows.reduce((s, r) => s + r.chatCount, 0);
  const inboundClientCalls = chatRows.reduce((s, r) => s + r.inboundClientCalls, 0);
  let replyWeight = 0;
  let replySum = 0;
  let closeWeight = 0;
  let closeSum = 0;
  for (const r of chatRows) {
    if (r.avgReplySeconds != null) {
      replySum += r.avgReplySeconds * r.chatCount;
      replyWeight += r.chatCount;
    }
    if (r.avgCloseMinutes != null) {
      closeSum += r.avgCloseMinutes * r.chatCount;
      closeWeight += r.chatCount;
    }
  }
  return {
    chatCount,
    inboundClientCalls,
    chatSharePct: chatCount + inboundClientCalls > 0 ? (chatCount / (chatCount + inboundClientCalls)) * 100 : 0,
    avgReplySeconds: replyWeight > 0 ? replySum / replyWeight : null,
    avgCloseMinutes: closeWeight > 0 ? closeSum / closeWeight : null,
  };
}

function computeMaxCombinedValue(rows: IntradayTrendRow[], metric: MetricKey): number {
  const byKey = new Map<string, { totalCalls: number; handleTimeWeightedSum: number }>();
  for (const r of rows) {
    const key = `${r.timeLabel}|${r.callDate}`;
    const agg = byKey.get(key) ?? { totalCalls: 0, handleTimeWeightedSum: 0 };
    agg.totalCalls += r.totalCalls;
    if (r.avgHandleTimeSeconds != null) {
      agg.handleTimeWeightedSum += r.avgHandleTimeSeconds * r.totalCalls;
    }
    byKey.set(key, agg);
  }

  let max = 0;
  for (const agg of byKey.values()) {
    const value = metric === "totalCalls" ? agg.totalCalls : agg.handleTimeWeightedSum;
    if (value > max) max = value;
  }
  return max;
}

const DENSITY_GRID_W = 90;
const DENSITY_GRID_H = 50;

// Background density layer for the scatter chart: bins dots into a small grid,
// smooths it with a box blur, then renders as a canvas image the browser
// upscales with bilinear interpolation — giving a soft, high-resolution look
// without thousands of DOM nodes.
const ScatterDensityBackground = React.memo(function ScatterDensityBackground({
  chartData,
  chartDays,
}: {
  chartData: Record<string, number | string>[];
  chartDays: string[];
}) {
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  const plotArea = usePlotArea();
  const [imageUrl, setImageUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    let ignore = false;

    const computeImageUrl = () => {
      if (!xScale || !yScale || !plotArea) return null;

      const grid = new Float32Array(DENSITY_GRID_W * DENSITY_GRID_H);
      for (const point of chartData) {
        const xPixel = xScale(point.time);
        if (xPixel == null) continue;
        const nx = (xPixel - plotArea.x) / plotArea.width;
        const gx = Math.min(DENSITY_GRID_W - 1, Math.max(0, Math.floor(nx * DENSITY_GRID_W)));

        for (const day of chartDays) {
          const v = point[day];
          if (typeof v !== "number") continue;
          const yPixel = yScale(v);
          if (yPixel == null) continue;
          const ny = (yPixel - plotArea.y) / plotArea.height;
          const gy = Math.min(DENSITY_GRID_H - 1, Math.max(0, Math.floor(ny * DENSITY_GRID_H)));
          grid[gy * DENSITY_GRID_W + gx] += 1;
        }
      }

      const blurred = boxBlur2D(grid, DENSITY_GRID_W, DENSITY_GRID_H, 3, 3);
      let maxCount = 0;
      for (const v of blurred) if (v > maxCount) maxCount = v;

      const canvas = document.createElement("canvas");
      canvas.width = DENSITY_GRID_W;
      canvas.height = DENSITY_GRID_H;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;

      const imgData = ctx.createImageData(DENSITY_GRID_W, DENSITY_GRID_H);
      for (let i = 0; i < blurred.length; i++) {
        const t = maxCount > 0 ? blurred[i] / maxCount : 0;
        const [r, g, b] = heatColorRgb(t);
        imgData.data[i * 4] = r;
        imgData.data[i * 4 + 1] = g;
        imgData.data[i * 4 + 2] = b;
        imgData.data[i * 4 + 3] = t <= 0.02 ? 0 : Math.round(40 + t * 215);
      }
      ctx.putImageData(imgData, 0, 0);
      return canvas.toDataURL();
    };

    Promise.resolve().then(() => {
      if (!ignore) setImageUrl(computeImageUrl());
    });

    return () => {
      ignore = true;
    };
  }, [xScale, yScale, plotArea, chartData, chartDays]);

  if (!imageUrl || !plotArea) return null;

  return (
    <image
      href={imageUrl}
      x={plotArea.x}
      y={plotArea.y}
      width={plotArea.width}
      height={plotArea.height}
      preserveAspectRatio="none"
    />
  );
});

// Catmull-Rom-ish smoothing: converts a polyline into cubic bezier segments
// through the same points, so the path reads as a smooth curve.
function smoothPath(points: { x: number; y: number }[]): string {
  if (points.length < 2) return "";
  if (points.length === 2) {
    return `M${points[0].x},${points[0].y} L${points[1].x},${points[1].y}`;
  }
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i === 0 ? i : i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2 < points.length ? i + 2 : i + 1];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${cp1x},${cp1y},${cp2x},${cp2y},${p2.x},${p2.y}`;
  }
  return d;
}

// A chosen percentile of the metric per interval, across days. Drawn as a raw
// SVG path from the axis scales directly — Recharts' <Line> connects points
// in array order, but its own category-domain ordering for a chart with many
// independently-`data`d Scatter series doesn't reliably match chronological
// order, which made the line double back on itself.
const ScatterPercentileLine = React.memo(function ScatterPercentileLine({
  chartData,
  chartDays,
  percentile,
}: {
  chartData: Record<string, number | string>[];
  chartDays: string[];
  percentile: number;
}) {
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();

  const pathD = React.useMemo(() => {
    if (!xScale || !yScale) return null;

    const points: { x: number; y: number }[] = [];
    for (const point of chartData) {
      const values = chartDays
        .map((day) => point[day])
        .filter((v): v is number => typeof v === "number")
        .sort((a, b) => a - b);
      if (values.length === 0) continue;

      const idx = (percentile / 100) * (values.length - 1);
      const lo = Math.floor(idx);
      const hi = Math.ceil(idx);
      const p = values[lo] + (values[hi] - values[lo]) * (idx - lo);

      const x = xScale(point.time);
      const y = yScale(p);
      if (x == null || y == null) continue;
      points.push({ x, y });
    }

    if (points.length < 2) return null;
    return smoothPath(points);
  }, [xScale, yScale, chartData, chartDays, percentile]);

  if (!pathD) return null;

  return <path d={pathD} fill="none" stroke={PERCENTILE_LINE_COLOR} strokeWidth={2} strokeDasharray="4 3" />;
});

const HEADCOUNT_AXIS_ID = "headcount";
const ABANDON_RATE_AXIS_ID = "abandonRate";
const INTERVAL_SECONDS = 15 * 60;

const CHAT_SHARE_AXIS_ID = "chatShare";
const CHAT_CLOSE_AXIS_ID = "closeTime";
const CHAT_REPLY1MIN_AXIS_ID = "replied1MinPct";

const CHAT_VOLUME_CHART_CONFIG: ChartConfig = {
  calls: { label: "Inbound client calls", color: "hsl(15 80% 50%)" },
  chats: { label: "Wira chats", color: HEADCOUNT_LINE_COLOR },
  chatShare: { label: "% chat", color: "hsl(150 60% 38%)" },
  contactRate: { label: "% chat + calls of total orders", color: ABANDON_RATE_LINE_COLOR },
  callAbandonRate: { label: "Call abandon rate", color: "hsl(0 75% 50%)" },
};

const CHAT_TIME_CHART_CONFIG: ChartConfig = {
  replyMinutes: { label: "Avg reply time (min)", color: HEADCOUNT_LINE_COLOR },
  closeHours: { label: "Avg close time (h)", color: "hsl(15 80% 50%)" },
  replied1MinPct: { label: "% replied ≤1 min", color: "hsl(150 60% 38%)" },
  replied1to5MinPct: { label: "% replied 1–5 min", color: "hsl(45 90% 48%)" },
  repliedOver5MinPct: { label: "% replied >5 min", color: "hsl(0 75% 50%)" },
};

const FIRST_TIME_CHAT_CHART_CONFIG: ChartConfig = {
  firstTimeUsers: { label: "New chat users", color: HEADCOUNT_LINE_COLOR },
  cumulativeUsers: { label: "Cumulative chat users", color: "hsl(15 80% 50%)" },
};
const FIRST_TIME_CUMULATIVE_AXIS_ID = "cumulativeUsers";

const CHANNEL_MIX_CHART_CONFIG: ChartConfig = {
  callOnly: { label: "Call only", color: "hsl(15 80% 50%)" },
  chatOnly: { label: "Chat only", color: HEADCOUNT_LINE_COLOR },
  both: { label: "Both call & chat", color: "hsl(270 60% 50%)" },
};

const TREND_LINE_COLOR = "hsl(0 0% 30%)";
const WEEKLY_CALL_TREND_CHART_CONFIG: ChartConfig = {
  client: { label: "Client", color: HEADCOUNT_LINE_COLOR },
  chinese_assistant: { label: "Chinese Assistant", color: "hsl(270 60% 50%)" },
  callsPerOrderPct: { label: "Calls / orders", color: "hsl(174 72% 40%)" },
  callTrend: { label: "Trend", color: TREND_LINE_COLOR },
};
const WEEKLY_CALLS_PER_ORDER_AXIS_ID = "callsPerOrderPct";

const WEEKLY_CALL_HOURS_CHART_CONFIG: ChartConfig = {
  clientHours: { label: "Client", color: HEADCOUNT_LINE_COLOR },
  chineseAssistantHours: { label: "Chinese Assistant", color: "hsl(270 60% 50%)" },
  avgTalkTimeSec: { label: "Avg talk time (sec)", color: "hsl(174 72% 40%)" },
  hoursTrend: { label: "Trend", color: TREND_LINE_COLOR },
};
const WEEKLY_AVG_HANDLE_AXIS_ID = "avgTalkTimeSec";

// Ordered palette for CA issue categories — stable order so colors don't shift as categories appear
const CA_ISSUE_COLORS: Record<string, string> = {
  // help — blue family
  "help:menu":                        "hsl(210 70% 50%)",
  "help:logistics":                   "hsl(210 70% 65%)",
  "help:pricing":                     "hsl(210 70% 35%)",
  "help:payment":                     "hsl(195 65% 45%)",
  "help:out_of_delivery_range":       "hsl(180 60% 42%)",
  // request — green family
  "request:rush":                     "hsl(142 60% 45%)",
  "request:item_owed":                "hsl(142 60% 60%)",
  "request:courtesy":                 "hsl(142 60% 30%)",
  // complaint — red family
  "complaint:food":                   "hsl(0 70% 55%)",
  "complaint:mistake":                "hsl(0 70% 38%)",
  // inconsistent_info — orange family
  "inconsistent_info:menu":           "hsl(35 90% 52%)",
  "inconsistent_info:general":        "hsl(35 90% 38%)",
  "inconsistent_info:other":          "hsl(35 90% 66%)",
  // followed_instruction — purple family
  "followed_instruction:told_to_call":"hsl(270 60% 52%)",
  // catch-all
  "other":                            "hsl(220 10% 70%)",
};
function caIssueCategoryColor(cat: string): string {
  return CA_ISSUE_COLORS[cat] ?? "hsl(220 15% 60%)";
}
function caIssueCategoryLabel(cat: string): string {
  if (cat === "other") return "Other";
  const parts = cat.split(":");
  const sub = parts[parts.length - 1];
  return sub.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function linearTrend(values: number[]): number[] {
  const n = values.length;
  if (n < 2) return values;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  const num = values.reduce((s, y, i) => s + (i - meanX) * (y - meanY), 0);
  const den = values.reduce((s, _, i) => s + (i - meanX) ** 2, 0);
  const slope = den !== 0 ? num / den : 0;
  const intercept = meanY - slope * meanX;
  return values.map((_, i) => Math.round((slope * i + intercept) * 10) / 10);
}

function formatMinutesDuration(minutes: number) {
  return minutes >= 120 ? `${(minutes / 60).toFixed(1)} h` : `${Math.round(minutes)} min`;
}

// Stable function reference (not recreated per render) — reads the color
// back out of each point's own data, since all days now share one <Scatter>
// series instead of one series per day.
function scatterDotShape(props: { cx?: number; cy?: number; payload?: { fill?: string } }) {
  return (
    <Dot cx={props.cx} cy={props.cy} r={2.5} fill={props.payload?.fill ?? "#888"} stroke="white" strokeWidth={0.75} />
  );
}

const DATE_PRESETS = (today: Date): { label: string; range: DateRange }[] => [
  { label: "Today", range: { from: today, to: today } },
  { label: "Yesterday", range: { from: subDays(today, 1), to: subDays(today, 1) } },
  { label: "Last 7 days", range: { from: subDays(today, 6), to: today } },
  { label: "Last 30 days", range: { from: subDays(today, 29), to: today } },
  { label: "This month", range: { from: startOfMonth(today), to: today } },
  {
    label: "Last month",
    range: { from: startOfMonth(subMonths(today, 1)), to: endOfMonth(subMonths(today, 1)) },
  },
  { label: "This quarter", range: { from: startOfQuarter(today), to: today } },
  {
    label: "Last quarter",
    range: { from: startOfQuarter(subQuarters(today, 1)), to: endOfQuarter(subQuarters(today, 1)) },
  },
];

export default function Home() {
  const today = React.useMemo(() => new Date(), []);
  const presets = React.useMemo(() => DATE_PRESETS(today), [today]);
  const yesterday = React.useMemo(() => new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1), [today]);
  const [dateRange, setDateRange] = React.useState<DateRange | undefined>({
    from: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7),
    to: yesterday,
  });
  const [selectedSkills, setSelectedSkills] = React.useState<Set<SkillKey>>(
    new Set(Object.keys(SKILLS) as SkillKey[])
  );
  const [selectedWeekdays, setSelectedWeekdays] = React.useState<Set<number>>(
    new Set(WEEKDAYS.map((w) => w.value))
  );
  const [metric, setMetric] = React.useState<MetricKey>("totalCalls");
  const [percentile, setPercentile] = React.useState<number>(100);
  const [enabledShiftPatterns, setEnabledShiftPatterns] = React.useState<Set<ShiftPatternKey>>(
    new Set(SHIFT_PATTERNS.map((p) => p.key))
  );
  const [otherShrinkagePct, setOtherShrinkagePct] = React.useState<number>(10);
  // Controls which sidebar filters are shown — the chat tab only uses the
  // date range, so the call-specific filters are hidden there.
  const [activeTab, setActiveTab] = React.useState("calls");
  // Hovered cell in the weekday heatmap table — used to cross-highlight the
  // full row and column under the pointer.
  const [hoveredCell, setHoveredCell] = React.useState<{ day: number; time: string } | null>(null);
  const [rows, setRows] = React.useState<DailyTrendRow[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [intradayRows, setIntradayRows] = React.useState<IntradayTrendRow[]>([]);
  const [intradayLoading, setIntradayLoading] = React.useState(false);
  const [intradayError, setIntradayError] = React.useState<string | null>(null);
  const [chatRows, setChatRows] = React.useState<ChatTrendRow[]>([]);
  const [chatLoading, setChatLoading] = React.useState(false);
  const [chatError, setChatError] = React.useState<string | null>(null);
  // Every type selected (the default) means no filter — every inbound chat,
  // matching the API's empty-requestType behavior.
  const [selectedChatRequestTypes, setSelectedChatRequestTypes] = React.useState<Set<ChatRequestTypeKey>>(
    new Set(CHAT_REQUEST_TYPES.map((t) => t.key))
  );
  // Same-length period immediately preceding the selected range — used to
  // show "vs previous period" comparisons on the calls tab's KPI cards.
  const [prevRows, setPrevRows] = React.useState<DailyTrendRow[]>([]);
  const [prevLoading, setPrevLoading] = React.useState(false);
  const [prevIntradayRows, setPrevIntradayRows] = React.useState<IntradayTrendRow[]>([]);
  const [prevIntradayLoading, setPrevIntradayLoading] = React.useState(false);
  const [prevChatRows, setPrevChatRows] = React.useState<ChatTrendRow[]>([]);
  const [prevChatLoading, setPrevChatLoading] = React.useState(false);
  const [firstTimeChatRows, setFirstTimeChatRows] = React.useState<{ callDate: string; firstTimeUsers: number }[]>([]);
  const [firstTimeChatLoading, setFirstTimeChatLoading] = React.useState(false);
  const [firstTimeChatError, setFirstTimeChatError] = React.useState<string | null>(null);
  const [channelMix, setChannelMix] = React.useState<{ weekStart: string; callOnly: number; chatOnly: number; both: number }[]>([]);
  const [channelMixLoading, setChannelMixLoading] = React.useState(false);
  const [channelMixError, setChannelMixError] = React.useState<string | null>(null);
  const [weeklyCallRows, setWeeklyCallRows] = React.useState<{ weekStart: string; client: number; chinese_assistant: number; totalOrders: number; callsPerOrderPct: number | null }[]>([]);
  const [weeklyCallLoading, setWeeklyCallLoading] = React.useState(false);
  const [weeklyCallError, setWeeklyCallError] = React.useState<string | null>(null);

  const [weeklyHoursRows, setWeeklyHoursRows] = React.useState<{ weekStart: string; clientHours: number; chineseAssistantHours: number; clientCalls: number; chineseAssistantCalls: number; clientTalkSec: number; chineseAssistantTalkSec: number }[]>([]);
  const [weeklyHoursLoading, setWeeklyHoursLoading] = React.useState(false);
  const [weeklyHoursError, setWeeklyHoursError] = React.useState<string | null>(null);
  const [trendsSkills, setTrendsSkills] = React.useState<Set<"client" | "chinese_assistant">>(new Set(["client", "chinese_assistant"]));

  const [caIssueData, setCAIssueData] = React.useState<{ weeks: string[]; categories: string[]; otherCodes: string[]; rows: Record<string, string | number>[] }>({ weeks: [], categories: [], otherCodes: [], rows: [] });
  const [caIssueLoading, setCAIssueLoading] = React.useState(false);
  const [caIssueError, setCAIssueError] = React.useState<string | null>(null);
  const [selectedCAIssues, setSelectedCAIssues] = React.useState<Set<string>>(new Set());
  const [caIssueCallStats, setCAIssueCallStats] = React.useState<{ weekStart: string; issueCode: string; callCount: number; handleHours: number; talkSec: number }[]>([]);

  // Per-week filtered CA call count/hours based on selectedCAIssues
  const filteredCAStats = React.useMemo(() => {
    const caFilterActive = caIssueData.categories.length > 0 && selectedCAIssues.size < caIssueData.categories.length;
    if (!caFilterActive) return null;
    const result: Record<string, { count: number; hours: number; talkSec: number }> = {};
    for (const row of caIssueCallStats) {
      const inTop = selectedCAIssues.has(row.issueCode);
      const inOther = selectedCAIssues.has("other") && caIssueData.otherCodes.includes(row.issueCode);
      if (!inTop && !inOther) continue;
      if (!result[row.weekStart]) result[row.weekStart] = { count: 0, hours: 0, talkSec: 0 };
      result[row.weekStart].count += row.callCount;
      result[row.weekStart].hours += row.handleHours;
      result[row.weekStart].talkSec += row.talkSec;
    }
    return result;
  }, [caIssueCallStats, selectedCAIssues, caIssueData]);

  const caIssueRowsFiltered = React.useMemo(() => {
    const base = caIssueData.rows.map((r) => {
      const out: Record<string, string | number> = { weekStart: r.weekStart };
      for (const cat of caIssueData.categories) out[cat] = selectedCAIssues.has(cat) ? (r[cat] as number) : 0;
      out.rowTotal = caIssueData.categories.reduce((s, cat) => s + (out[cat] as number), 0);
      return out;
    });
    const completeIssues = base.slice(0, -1).map((r) => r.rowTotal as number);
    const issueTrendValues = linearTrend(completeIssues);
    return base.map((r, i, arr) => ({ ...r, issueTrend: i < arr.length - 1 ? issueTrendValues[i] : null }));
  }, [caIssueData, selectedCAIssues]);

  const weeklyCallRowsFiltered = React.useMemo(() => {
    const base = weeklyCallRows.map((r) => {
      const caCount = filteredCAStats ? (filteredCAStats[r.weekStart]?.count ?? 0) : r.chinese_assistant;
      const filteredCalls =
        (trendsSkills.has("client") ? r.client : 0) +
        (trendsSkills.has("chinese_assistant") ? caCount : 0);
      const chinese_assistant = trendsSkills.has("chinese_assistant") ? caCount : 0;
      return {
        ...r,
        chinese_assistant,
        filteredCalls,
        callsPerOrderPct: r.totalOrders > 0 ? Math.round((filteredCalls / r.totalOrders) * 10000) / 100 : null,
      };
    });
    // Exclude the last (incomplete) week from regression; regress only on non-null pct values
    const complete = base.slice(0, -1);
    const nonNull = complete.map((r, i) => ({ i, v: r.callsPerOrderPct })).filter((x) => x.v !== null) as { i: number; v: number }[];
    let slope = 0, intercept = 0;
    if (nonNull.length >= 2) {
      const meanX = nonNull.reduce((s, x) => s + x.i, 0) / nonNull.length;
      const meanY = nonNull.reduce((s, x) => s + x.v, 0) / nonNull.length;
      const num = nonNull.reduce((s, x) => s + (x.i - meanX) * (x.v - meanY), 0);
      const den = nonNull.reduce((s, x) => s + (x.i - meanX) ** 2, 0);
      slope = den !== 0 ? num / den : 0;
      intercept = meanY - slope * meanX;
    }
    return base.map((r, i, arr) => ({
      ...r,
      callTrend: i < arr.length - 1 ? Math.round((slope * i + intercept) * 100) / 100 : null,
    }));
  }, [weeklyCallRows, trendsSkills, filteredCAStats]);

  const weeklyHoursRowsFiltered = React.useMemo(() => {
    const base = weeklyHoursRows.map((r) => {
      const caStats = filteredCAStats?.[r.weekStart];
      const caHours = filteredCAStats ? (caStats?.hours ?? 0) : r.chineseAssistantHours;
      const caCalls = filteredCAStats ? (caStats?.count ?? 0) : r.chineseAssistantCalls;
      const caTalkSec = filteredCAStats ? (caStats?.talkSec ?? 0) : r.chineseAssistantTalkSec;
      const filteredCalls =
        (trendsSkills.has("client") ? r.clientCalls : 0) +
        (trendsSkills.has("chinese_assistant") ? caCalls : 0);
      const filteredTalkSec =
        (trendsSkills.has("client") ? r.clientTalkSec : 0) +
        (trendsSkills.has("chinese_assistant") ? caTalkSec : 0);
      const filteredHours =
        (trendsSkills.has("client") ? r.clientHours : 0) +
        (trendsSkills.has("chinese_assistant") ? caHours : 0);
      const chineseAssistantHours = trendsSkills.has("chinese_assistant") ? caHours : 0;
      return {
        ...r,
        chineseAssistantHours,
        filteredHours,
        avgTalkTimeSec: filteredCalls > 0 ? Math.round((filteredTalkSec / filteredCalls) * 100) / 100 : null,
      };
    });
    const completeHours = base.slice(0, -1).map((r) => r.filteredHours);
    const hoursTrendValues = linearTrend(completeHours);
    return base.map((r, i, arr) => ({ ...r, hoursTrend: i < arr.length - 1 ? hoursTrendValues[i] : null }));
  }, [weeklyHoursRows, trendsSkills, filteredCAStats]);

  const prevDateRange = React.useMemo(() => {
    if (!dateRange?.from || !dateRange?.to) return undefined;
    const days = differenceInCalendarDays(dateRange.to, dateRange.from) + 1;
    return { from: subDays(dateRange.from, days), to: subDays(dateRange.to, days) };
  }, [dateRange]);

  React.useEffect(() => {
    if (!dateRange?.from || !dateRange?.to) return;
    const start = toISODate(dateRange.from);
    const end = toISODate(dateRange.to);
    let ignore = false;

    Promise.resolve().then(() => {
      if (ignore) return;
      setLoading(true);
      setError(null);
    });

    fetch(`/api/trends?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load trends");
        if (!ignore) setRows(body.rows as DailyTrendRow[]);
      })
      .catch((err) => {
        if (!ignore) setError(err instanceof Error ? err.message : "Unknown error");
      })
      .finally(() => {
        if (!ignore) setLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [dateRange]);

  React.useEffect(() => {
    if (!dateRange?.from || !dateRange?.to) return;
    const start = toISODate(dateRange.from);
    const end = toISODate(dateRange.to);
    let ignore = false;

    Promise.resolve().then(() => {
      if (ignore) return;
      setIntradayLoading(true);
      setIntradayError(null);
    });

    fetch(`/api/intraday-trends?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load intraday trends");
        if (!ignore) setIntradayRows(body.rows as IntradayTrendRow[]);
      })
      .catch((err) => {
        if (!ignore) setIntradayError(err instanceof Error ? err.message : "Unknown error");
      })
      .finally(() => {
        if (!ignore) setIntradayLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [dateRange]);

  React.useEffect(() => {
    if (!prevDateRange) return;
    const start = toISODate(prevDateRange.from);
    const end = toISODate(prevDateRange.to);
    let ignore = false;

    Promise.resolve().then(() => {
      if (ignore) return;
      setPrevLoading(true);
    });

    fetch(`/api/trends?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load previous-period trends");
        if (!ignore) setPrevRows(body.rows as DailyTrendRow[]);
      })
      .catch(() => {
        // Comparison is a soft-fail feature — silently show "n/a" rather
        // than surfacing a second error banner alongside the main fetch.
      })
      .finally(() => {
        if (!ignore) setPrevLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [prevDateRange]);

  React.useEffect(() => {
    if (!prevDateRange) return;
    const start = toISODate(prevDateRange.from);
    const end = toISODate(prevDateRange.to);
    let ignore = false;

    Promise.resolve().then(() => {
      if (ignore) return;
      setPrevIntradayLoading(true);
    });

    fetch(`/api/intraday-trends?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load previous-period intraday trends");
        if (!ignore) setPrevIntradayRows(body.rows as IntradayTrendRow[]);
      })
      .catch(() => {
        // Soft-fail, same as above.
      })
      .finally(() => {
        if (!ignore) setPrevIntradayLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [prevDateRange]);

  React.useEffect(() => {
    if (!prevDateRange) return;
    const start = toISODate(prevDateRange.from);
    const end = toISODate(prevDateRange.to);
    let ignore = false;

    Promise.resolve().then(() => {
      if (ignore) return;
      setPrevChatLoading(true);
    });

    const requestTypeParam =
      selectedChatRequestTypes.size === CHAT_REQUEST_TYPES.length
        ? ""
        : `&requestType=${Array.from(selectedChatRequestTypes).join(",")}`;
    fetch(`/api/chat-trends?start=${start}&end=${end}${requestTypeParam}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load previous-period chat trends");
        if (!ignore) setPrevChatRows(body.rows as ChatTrendRow[]);
      })
      .catch(() => {
        // Soft-fail, same as the other previous-period fetches.
      })
      .finally(() => {
        if (!ignore) setPrevChatLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [prevDateRange, selectedChatRequestTypes]);

  React.useEffect(() => {
    if (!dateRange?.from || !dateRange?.to) return;
    const start = toISODate(dateRange.from);
    const end = toISODate(dateRange.to);
    let ignore = false;

    Promise.resolve().then(() => {
      if (ignore) return;
      setChatLoading(true);
      setChatError(null);
    });

    const requestTypeParam =
      selectedChatRequestTypes.size === CHAT_REQUEST_TYPES.length
        ? ""
        : `&requestType=${Array.from(selectedChatRequestTypes).join(",")}`;
    fetch(`/api/chat-trends?start=${start}&end=${end}${requestTypeParam}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load chat trends");
        if (!ignore) setChatRows(body.rows as ChatTrendRow[]);
      })
      .catch((err) => {
        if (!ignore) setChatError(err instanceof Error ? err.message : "Unknown error");
      })
      .finally(() => {
        if (!ignore) setChatLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [dateRange, selectedChatRequestTypes]);

  React.useEffect(() => {
    if (!dateRange?.from || !dateRange?.to) return;
    const start = toISODate(dateRange.from);
    const end = toISODate(dateRange.to);
    let ignore = false;

    Promise.resolve().then(() => {
      if (ignore) return;
      setFirstTimeChatLoading(true);
      setFirstTimeChatError(null);
    });

    fetch(`/api/chat-first-time?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load first-time chat data");
        if (!ignore) setFirstTimeChatRows(body.rows);
      })
      .catch((err) => {
        if (!ignore) setFirstTimeChatError(err instanceof Error ? err.message : "Unknown error");
      })
      .finally(() => {
        if (!ignore) setFirstTimeChatLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [dateRange]);

  React.useEffect(() => {
    if (!dateRange?.from || !dateRange?.to) return;
    const start = toISODate(dateRange.from);
    const end = toISODate(dateRange.to);
    let ignore = false;

    Promise.resolve().then(() => {
      if (ignore) return;
      setChannelMixLoading(true);
      setChannelMixError(null);
    });

    fetch(`/api/channel-mix?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load channel mix");
        if (!ignore) setChannelMix(
          body.rows.map((r: { weekStart: string; callOnly: number; chatOnly: number; both: number }) => {
            const total = r.callOnly + r.chatOnly + r.both;
            const pct = (n: number) => total > 0 ? Math.round((n / total) * 1000) / 10 : 0;
            const callOnly = pct(r.callOnly);
            const chatOnly = pct(r.chatOnly);
            return { weekStart: r.weekStart, callOnly, chatOnly, both: Math.round((100 - callOnly - chatOnly) * 10) / 10 };
          })
        );
      })
      .catch((err) => {
        if (!ignore) setChannelMixError(err instanceof Error ? err.message : "Unknown error");
      })
      .finally(() => {
        if (!ignore) setChannelMixLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [dateRange]);

  React.useEffect(() => {
    let ignore = false;
    const year = new Date().getFullYear();
    const start = `${year}-01-01`;
    const end = toISODate(yesterday);

    Promise.resolve().then(() => {
      if (ignore) return;
      setWeeklyCallLoading(true);
      setWeeklyCallError(null);
      setWeeklyHoursLoading(true);
      setWeeklyHoursError(null);
      setCAIssueLoading(true);
      setCAIssueError(null);
    });

    fetch(`/api/weekly-call-trends?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load weekly call trends");
        if (!ignore) setWeeklyCallRows(body.rows);
      })
      .catch((err) => {
        if (!ignore) setWeeklyCallError(err instanceof Error ? err.message : "Unknown error");
      })
      .finally(() => {
        if (!ignore) setWeeklyCallLoading(false);
      });

    fetch(`/api/weekly-call-hours?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load weekly call hours");
        if (!ignore) setWeeklyHoursRows(body.rows);
      })
      .catch((err) => {
        if (!ignore) setWeeklyHoursError(err instanceof Error ? err.message : "Unknown error");
      })
      .finally(() => {
        if (!ignore) setWeeklyHoursLoading(false);
      });

    fetch(`/api/ca-issue-trends?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load CA issue trends");
        if (!ignore) { setCAIssueData(body); setSelectedCAIssues(new Set(body.categories)); }
      })
      .catch((err) => {
        if (!ignore) setCAIssueError(err instanceof Error ? err.message : "Unknown error");
      })
      .finally(() => {
        if (!ignore) setCAIssueLoading(false);
      });

    fetch(`/api/ca-issue-call-stats?start=${start}&end=${end}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load CA issue call stats");
        if (!ignore) setCAIssueCallStats(body.rows);
      })
      .catch((err) => {
        if (!ignore) setCAIssueError(err instanceof Error ? err.message : "Unknown error");
      })
      .finally(() => {
        if (!ignore) setCAIssueLoading(false);
      });

    return () => { ignore = true; };
  }, [yesterday]);

  const filteredRows = React.useMemo(
    () =>
      rows.filter(
        (r) => selectedSkills.has(r.skill) && selectedWeekdays.has(getDay(parseISODateLocal(r.callDate)))
      ),
    [rows, selectedSkills, selectedWeekdays]
  );

  const toggleSkill = (key: SkillKey) => {
    setSelectedSkills((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleChatRequestType = (key: ChatRequestTypeKey) => {
    setSelectedChatRequestTypes((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleWeekday = (value: number) => {
    setSelectedWeekdays((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  };

  const toggleShiftPattern = (key: ShiftPatternKey) => {
    setEnabledShiftPatterns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const kpis = React.useMemo(() => {
    const totalCalls = filteredRows.reduce((s, r) => s + r.totalCalls, 0);
    const totalHandleTimeSeconds = filteredRows.reduce(
      (s, r) => s + (r.avgHandleTimeSeconds ?? 0) * r.totalCalls,
      0
    );
    const abandonedCalls = filteredRows.reduce((s, r) => s + r.abandonedCalls, 0);
    return {
      totalCalls,
      totalHandleTimeSeconds,
      abandonedCalls,
      abandonmentRatePct: totalCalls > 0 ? (abandonedCalls / totalCalls) * 100 : 0,
    };
  }, [filteredRows]);

  const prevFilteredRows = React.useMemo(
    () =>
      prevRows.filter(
        (r) => selectedSkills.has(r.skill) && selectedWeekdays.has(getDay(parseISODateLocal(r.callDate)))
      ),
    [prevRows, selectedSkills, selectedWeekdays]
  );

  const prevKpis = React.useMemo(() => {
    const totalCalls = prevFilteredRows.reduce((s, r) => s + r.totalCalls, 0);
    const totalHandleTimeSeconds = prevFilteredRows.reduce(
      (s, r) => s + (r.avgHandleTimeSeconds ?? 0) * r.totalCalls,
      0
    );
    const abandonedCalls = prevFilteredRows.reduce((s, r) => s + r.abandonedCalls, 0);
    return {
      totalCalls,
      totalHandleTimeSeconds,
      abandonmentRatePct: totalCalls > 0 ? (abandonedCalls / totalCalls) * 100 : 0,
    };
  }, [prevFilteredRows]);

  const filteredIntradayRows = React.useMemo(
    () =>
      intradayRows.filter(
        (r) => selectedSkills.has(r.skill) && selectedWeekdays.has(getDay(parseISODateLocal(r.callDate)))
      ),
    [intradayRows, selectedSkills, selectedWeekdays]
  );

  // Skill filter applied, but not the weekday filter — used to compute each
  // weekday's own max headcount independent of which weekdays are selected.
  const skillFilteredIntradayRows = React.useMemo(
    () => intradayRows.filter((r) => selectedSkills.has(r.skill)),
    [intradayRows, selectedSkills]
  );

  // The metric axis's fixed baseline: max value with no skill/weekday
  // filtering at all (intradayRows is the raw fetch, before either filter).
  const unfilteredMaxValue = React.useMemo(
    () => computeMaxCombinedValue(intradayRows, metric),
    [intradayRows, metric]
  );

  // One series per calendar day, x-axis = 15-minute time-of-day buckets.
  // Each point combines (sums/recomputes) the selected skills for that bucket.
  const { chartData, chartDays } = React.useMemo(() => {
    type Agg = {
      totalCalls: number;
      handleTimeWeightedSum: number;
    };
    const byTime = new Map<string, Map<string, Agg>>(); // timeLabel -> callDate -> agg
    const days = new Set<string>();

    for (const r of filteredIntradayRows) {
      days.add(r.callDate);
      const byDay = byTime.get(r.timeLabel) ?? new Map<string, Agg>();
      const agg = byDay.get(r.callDate) ?? { totalCalls: 0, handleTimeWeightedSum: 0 };
      agg.totalCalls += r.totalCalls;
      if (r.avgHandleTimeSeconds != null) {
        agg.handleTimeWeightedSum += r.avgHandleTimeSeconds * r.totalCalls;
      }
      byDay.set(r.callDate, agg);
      byTime.set(r.timeLabel, byDay);
    }

    const sortedDays = Array.from(days).sort();

    const data = Array.from(byTime.entries())
      .map(([timeLabel, byDay]) => {
        const point: Record<string, number | string> = { time: timeLabel };
        for (const day of sortedDays) {
          const agg = byDay.get(day);
          if (!agg) continue;
          const combined: Record<MetricKey, number> = {
            totalCalls: agg.totalCalls,
            totalHandleTimeSeconds: agg.handleTimeWeightedSum,
          };
          point[day] = combined[metric];
        }
        return point;
      })
      .sort((a, b) => String(a.time).localeCompare(String(b.time)));

    return { chartData: data, chartDays: sortedDays };
  }, [filteredIntradayRows, metric]);

  // Abandon rate overlay: aggregated (not per-day) across the currently
  // filtered rows at each time-of-day bucket, since it's a rate trend rather
  // than a staffing target.
  const abandonRateData = React.useMemo(() => {
    const byTime = new Map<string, { abandoned: number; total: number }>();
    for (const r of filteredIntradayRows) {
      const agg = byTime.get(r.timeLabel) ?? { abandoned: 0, total: 0 };
      agg.abandoned += r.abandonedCalls;
      agg.total += r.totalCalls;
      byTime.set(r.timeLabel, agg);
    }
    return chartData.map((p) => {
      const time = String(p.time);
      const agg = byTime.get(time);
      return { time, abandonRate: agg && agg.total > 0 ? (agg.abandoned / agg.total) * 100 : 0 };
    });
  }, [filteredIntradayRows, chartData]);

  const unfilteredMaxAbandonRate = React.useMemo(
    () => abandonRateData.reduce((max, d) => Math.max(max, d.abandonRate), 0),
    [abandonRateData]
  );

  // Required headcount per interval, independent of the selected chart
  // metric — always derived from actual call volume x handle time (i.e.
  // total workload), regardless of which one is currently plotted.
  //
  // Models real shift scheduling rather than assuming staffing can flex
  // every 15 minutes: agents work fixed-length shifts with a break block
  // near the middle, and shifts are greedily placed to cover the
  // percentile-level demand curve. "Other shrinkage" (training, meetings,
  // sick, etc. — anything besides the modeled lunch/break) inflates the
  // demand curve before shifts are placed against it.
  const activeShiftPatterns = React.useMemo(
    () =>
      SHIFT_PATTERNS.filter((p) => enabledShiftPatterns.has(p.key)).map((p) => ({
        shiftIntervals: Math.round((p.hours * 60) / 15),
        breakIntervals: Math.round(p.breakMinutes / 15),
      })),
    [enabledShiftPatterns]
  );

  // Headcount axis's fixed baseline: max headcount with no skill/weekday
  // filtering (mirrors unfilteredMaxValue for the metric axis) — still
  // responds to percentile/shrinkage/shift-pattern changes since those
  // define what "headcount" means, not a filter over rows. The projection
  // is per-weekday (heaviest selected day), so the ceiling is the max
  // across every individual weekday.
  const unfilteredMaxHeadcount = React.useMemo(() => {
    let perWeekdayMax = 0;
    for (const w of WEEKDAYS) {
      const rowsForDay = intradayRows.filter((r) => getDay(parseISODateLocal(r.callDate)) === w.value);
      const dayMax = computeHeadcountByTime(
        rowsForDay,
        percentile,
        otherShrinkagePct,
        activeShiftPatterns
      ).reduce((max, d) => Math.max(max, d.headcount), 0);
      if (dayMax > perWeekdayMax) perWeekdayMax = dayMax;
    }
    return perWeekdayMax;
  }, [intradayRows, percentile, otherShrinkagePct, activeShiftPatterns]);

  // Previous-period skill filter applied (weekday filter re-applied inside
  // the helper, matching the current period's basis) — feeds the Max
  // Headcount KPI's "vs previous period" comparison.
  const prevSkillFilteredIntradayRows = React.useMemo(
    () => prevIntradayRows.filter((r) => selectedSkills.has(r.skill)),
    [prevIntradayRows, selectedSkills]
  );

  const prevMaxHeadcount = React.useMemo(
    () =>
      computeMaxHeadcountAcrossWeekdays(
        prevSkillFilteredIntradayRows,
        selectedWeekdays,
        percentile,
        otherShrinkagePct,
        activeShiftPatterns
      ),
    [prevSkillFilteredIntradayRows, selectedWeekdays, percentile, otherShrinkagePct, activeShiftPatterns]
  );

  // Each weekday's own max headcount (skill filter applied, weekday filter
  // ignored) — shown next to the weekday checkboxes.
  // Full headcount curve per weekday (skill filter applied, weekday filter
  // ignored — every weekday is shown regardless of the checkbox state).
  const weekdayHeadcountCurves = React.useMemo(
    () =>
      WEEKDAYS.map((w) => {
        const rowsForDay = skillFilteredIntradayRows.filter(
          (r) => getDay(parseISODateLocal(r.callDate)) === w.value
        );
        return { weekday: w, data: computeHeadcountByTime(rowsForDay, percentile, otherShrinkagePct, activeShiftPatterns) };
      }),
    [skillFilteredIntradayRows, percentile, otherShrinkagePct, activeShiftPatterns]
  );

  const weekdayMaxHeadcounts = React.useMemo(() => {
    const result = new Map<number, number>();
    for (const { weekday, data } of weekdayHeadcountCurves) {
      result.set(weekday.value, data.reduce((max, d) => Math.max(max, d.headcount), 0));
    }
    return result;
  }, [weekdayHeadcountCurves]);

  // Headcount projection: per-interval max across the SELECTED weekdays'
  // individual curves, i.e. staffing for the heaviest selected day at each
  // time. Aggregating all selected days into one percentile curve instead
  // would dilute a busy weekday's demand with the quiet days' and
  // understate the staffing actually needed on the heavy day.
  const headcountData = React.useMemo(() => {
    const byWeekday = weekdayHeadcountCurves
      .filter(({ weekday }) => selectedWeekdays.has(weekday.value))
      .map(({ data }) => new Map(data.map((d) => [String(d.time), d.headcount])));
    return chartData.map((p) => {
      const time = String(p.time);
      return {
        time,
        headcount: byWeekday.reduce((max, m) => Math.max(max, m.get(time) ?? 0), 0),
      };
    });
  }, [weekdayHeadcountCurves, selectedWeekdays, chartData]);

  // One row per time interval, one column per weekday — feeds the heatmap
  // table below the scatterplot.
  const weekdayHeadcountTableRows = React.useMemo(() => {
    const canonicalTimes = chartData.map((p) => p.time);
    const byWeekday = new Map(
      weekdayHeadcountCurves.map(({ weekday, data }) => [
        weekday.value,
        new Map(data.map((d) => [d.time, d.headcount])),
      ])
    );
    return canonicalTimes.map((t) => {
      const time = String(t);
      const values: Record<number, number> = {};
      for (const w of WEEKDAYS) {
        values[w.value] = byWeekday.get(w.value)?.get(time) ?? 0;
      }
      return { time, values };
    });
  }, [weekdayHeadcountCurves, chartData]);

  const weekdayHeadcountTableMax = React.useMemo(
    () =>
      weekdayHeadcountTableRows.reduce(
        (max, row) => Math.max(max, ...WEEKDAYS.map((w) => row.values[w.value])),
        0
      ),
    [weekdayHeadcountTableRows]
  );

  // Sensitivity table: max headcount needed at every percentile from 100th
  // down to 80th, under the current skill/weekday filters and assumptions.
  // Total calls / total handle time are the same percentile applied to each
  // day's whole-day totals — the volume/workload behind that headcount figure.
  const percentileHeadcountTable = React.useMemo(() => {
    const byDay = new Map<string, { totalCalls: number; totalHandleTimeSeconds: number }>();
    for (const r of filteredIntradayRows) {
      const agg = byDay.get(r.callDate) ?? { totalCalls: 0, totalHandleTimeSeconds: 0 };
      agg.totalCalls += r.totalCalls;
      if (r.avgHandleTimeSeconds != null) {
        agg.totalHandleTimeSeconds += r.avgHandleTimeSeconds * r.totalCalls;
      }
      byDay.set(r.callDate, agg);
    }
    const dailyTotalCalls = Array.from(byDay.values())
      .map((a) => a.totalCalls)
      .sort((a, b) => a - b);
    const dailyHandleTime = Array.from(byDay.values())
      .map((a) => a.totalHandleTimeSeconds)
      .sort((a, b) => a - b);

    const percentileOf = (sorted: number[], p: number) => {
      if (sorted.length === 0) return 0;
      const idx = (p / 100) * (sorted.length - 1);
      const lo = Math.floor(idx);
      const hi = Math.ceil(idx);
      return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
    };

    // Max headcount at each percentile follows the projection line's basis:
    // each selected weekday's own curve, then the heaviest of those days.
    const rowsBySelectedWeekday = WEEKDAYS.filter((w) => selectedWeekdays.has(w.value)).map((w) =>
      skillFilteredIntradayRows.filter((r) => getDay(parseISODateLocal(r.callDate)) === w.value)
    );

    const rows = PERCENTILE_TABLE_VALUES.map((p) => {
      const maxHeadcount = rowsBySelectedWeekday.reduce((max, rowsForDay) => {
        const hc = computeHeadcountByTime(rowsForDay, p, otherShrinkagePct, activeShiftPatterns);
        return Math.max(max, hc.reduce((m, d) => Math.max(m, d.headcount), 0));
      }, 0);
      return {
        percentile: p,
        totalCalls: percentileOf(dailyTotalCalls, p),
        totalHandleTimeSeconds: percentileOf(dailyHandleTime, p),
        maxHeadcount,
      };
    });
    // Reduction is measured against the currently selected percentile line,
    // so rows above it show a negative value (extra headcount needed).
    const baseline = rows.find((r) => r.percentile === percentile)?.maxHeadcount ?? 0;
    return rows.map((r) => ({
      ...r,
      pctReduction: baseline > 0 ? ((baseline - r.maxHeadcount) / baseline) * 100 : 0,
    }));
  }, [
    filteredIntradayRows,
    skillFilteredIntradayRows,
    selectedWeekdays,
    percentile,
    otherShrinkagePct,
    activeShiftPatterns,
  ]);

  const peakHeadcountPoint = React.useMemo(() => {
    if (headcountData.length === 0) return null;
    return headcountData.reduce((best, d) => (d.headcount > best.headcount ? d : best), headcountData[0]);
  }, [headcountData]);

  const chatKpis = React.useMemo(() => computeChatKpis(chatRows), [chatRows]);
  const prevChatKpis = React.useMemo(() => computeChatKpis(prevChatRows), [prevChatRows]);

  const chatChartData = React.useMemo(
    () =>
      chatRows.map((r) => ({
        date: r.callDate,
        chats: r.chatCount,
        calls: r.inboundClientCalls,
        chatShare:
          r.chatCount + r.inboundClientCalls > 0
            ? Math.round((r.chatCount / (r.chatCount + r.inboundClientCalls)) * 1000) / 10
            : 0,
        contactRate:
          r.totalOrders > 0
            ? Math.round(((r.chatCount + r.inboundClientCalls) / r.totalOrders) * 1000) / 10
            : 0,
        callAbandonRate:
          r.cosInboundCalls > 0
            ? Math.round((r.cosAbandonedCalls / r.cosInboundCalls) * 1000) / 10
            : 0,
        replyMinutes: r.avgReplySeconds != null ? Math.round((r.avgReplySeconds / 60) * 10) / 10 : null,
        closeHours: r.avgCloseMinutes != null ? Math.round((r.avgCloseMinutes / 60) * 10) / 10 : null,
        replied1MinPct: r.replied1MinPct ?? null,
        replied1to5MinPct: r.replied1to5MinPct ?? null,
        repliedOver5MinPct: r.repliedOver5MinPct ?? null,
      })),
    [chatRows]
  );

  const chartConfig: ChartConfig = React.useMemo(() => {
    const config: ChartConfig = {};
    chartDays.forEach((day, i) => {
      config[day] = { label: format(new Date(day), "EEEE, MMM d, yyyy"), color: dayColor(i) };
    });
    return config;
  }, [chartDays]);

  const timeTicks = React.useMemo(() => chartData.map((p) => p.time), [chartData]);

  // A single flat array (not ~30 separate <Scatter> series) — far cheaper
  // for React/Recharts to reconcile on every interaction, since each extra
  // series is its own component subtree. Colored per-point via `fill` in
  // the data itself, read back out by a shape function. Iterating chartData
  // (already time-sorted) in order, and only adding per-day entries within
  // each time bucket, keeps the flat array's own time values encountered in
  // chronological order — no risk of the category-domain-ordering bug this
  // replaced (that was a consequence of merging *multiple* series with
  // different per-day subsets, which no longer applies with just one).
  const dayColorMap = React.useMemo(() => {
    const map: Record<string, string> = {};
    chartDays.forEach((day, i) => {
      map[day] = dayColor(i);
    });
    return map;
  }, [chartDays]);

  const allScatterPoints = React.useMemo(
    () =>
      chartData.flatMap((p) =>
        chartDays
          .filter((day) => p[day] != null)
          .map((day) => ({ time: p.time, value: p[day], date: day, fill: dayColorMap[day] }))
      ),
    [chartData, chartDays, dayColorMap]
  );

  return (
    <div className="flex min-h-screen">
      <aside className="w-72 shrink-0 border-r p-6 space-y-6">
        <div>
          <h2 className="text-sm font-semibold mb-3">Date range</h2>
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  variant="outline"
                  className={cn(
                    "w-full justify-start text-left font-normal",
                    !dateRange && "text-muted-foreground"
                  )}
                />
              }
            >
              <CalendarIcon className="mr-2 h-4 w-4" />
              {dateRange?.from ? (
                dateRange.to ? (
                  <>
                    {format(dateRange.from, "LLL d, y")} - {format(dateRange.to, "LLL d, y")}
                  </>
                ) : (
                  format(dateRange.from, "LLL d, y")
                )
              ) : (
                <span>Pick a date range</span>
              )}
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <div className="flex">
                <div className="flex flex-col gap-1 border-r p-2">
                  {presets.map((preset) => (
                    <Button
                      key={preset.label}
                      variant="ghost"
                      size="sm"
                      className="justify-start font-normal"
                      onClick={() => setDateRange(preset.range)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
                <Calendar
                  mode="range"
                  defaultMonth={dateRange?.from}
                  selected={dateRange}
                  onSelect={setDateRange}
                  numberOfMonths={1}
                  disabled={{ after: today }}
                />
              </div>
            </PopoverContent>
          </Popover>
        </div>

        {activeTab === "trends" && (
          <>
          <div>
            <h2 className="text-sm font-semibold mb-3">Skills</h2>
            <div className="space-y-2">
              {(["client", "chinese_assistant"] as const).map((skill) => (
                <div key={skill} className="flex items-center gap-2">
                  <Checkbox
                    id={`trends-skill-${skill}`}
                    checked={trendsSkills.has(skill)}
                    onCheckedChange={(checked) => {
                      setTrendsSkills((prev) => {
                        const next = new Set(prev);
                        if (checked) next.add(skill); else next.delete(skill);
                        return next;
                      });
                    }}
                  />
                  <Label htmlFor={`trends-skill-${skill}`} className="font-normal">
                    {skill === "client" ? "Client" : "Chinese Assistant"}
                  </Label>
                </div>
              ))}
            </div>
          </div>
          {caIssueData.categories.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold">CA Issue Category</h2>
                <button
                  className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setSelectedCAIssues(
                    selectedCAIssues.size === caIssueData.categories.length
                      ? new Set()
                      : new Set(caIssueData.categories)
                  )}
                >
                  {selectedCAIssues.size === caIssueData.categories.length ? "None" : "All"}
                </button>
              </div>
              <div className="space-y-2">
                {caIssueData.categories.map((cat) => (
                  <div key={cat} className="flex items-center gap-2">
                    <Checkbox
                      id={`ca-issue-${cat}`}
                      checked={selectedCAIssues.has(cat)}
                      onCheckedChange={(checked) => {
                        setSelectedCAIssues((prev) => {
                          const next = new Set(prev);
                          if (checked) next.add(cat); else next.delete(cat);
                          return next;
                        });
                      }}
                    />
                    <span className="flex items-center gap-1.5 text-sm font-normal">
                      <span className="inline-block w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: caIssueCategoryColor(cat) }} />
                      {caIssueCategoryLabel(cat)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          </>
        )}

        {activeTab === "chat" && (
          <div>
            <h2 className="text-sm font-semibold mb-3">Request type</h2>
            <div className="space-y-2">
              {CHAT_REQUEST_TYPES.map((t) => (
                <div key={t.key} className="flex items-center gap-2">
                  <Checkbox
                    id={`chat-request-type-${t.key}`}
                    checked={selectedChatRequestTypes.has(t.key)}
                    onCheckedChange={() => toggleChatRequestType(t.key)}
                  />
                  <Label htmlFor={`chat-request-type-${t.key}`} className="font-normal">
                    {t.label}
                  </Label>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === "calls" && (
        <>
        <div>
          <h2 className="text-sm font-semibold mb-3">Skills</h2>
          <div className="space-y-2">
            {(Object.keys(SKILLS) as SkillKey[]).map((key) => (
              <div key={key} className="flex items-center gap-2">
                <Checkbox
                  id={key}
                  checked={selectedSkills.has(key)}
                  onCheckedChange={() => toggleSkill(key)}
                />
                <Label htmlFor={key} className="font-normal">
                  {SKILLS[key]}
                </Label>
              </div>
            ))}
          </div>
        </div>

        <div>
          <h2 className="text-sm font-semibold mb-3">Day of week</h2>
          <div className="grid grid-cols-2 gap-2">
            {WEEKDAYS.map(({ label, value }) => (
              <div key={value} className="flex items-center gap-2">
                <Checkbox
                  id={`weekday-${value}`}
                  checked={selectedWeekdays.has(value)}
                  onCheckedChange={() => toggleWeekday(value)}
                />
                <Label htmlFor={`weekday-${value}`} className="font-normal">
                  {label} ({weekdayMaxHeadcounts.get(value) ?? 0})
                </Label>
              </div>
            ))}
          </div>
        </div>

        <div>
          <h2 className="text-sm font-semibold mb-3">Metric</h2>
          <RadioGroup value={metric} onValueChange={(v) => setMetric(v as MetricKey)}>
            {(Object.keys(METRICS) as MetricKey[]).map((key) => (
              <div key={key} className="flex items-center gap-2">
                <RadioGroupItem value={key} id={key} />
                <Label htmlFor={key} className="font-normal">
                  {METRICS[key]}
                </Label>
              </div>
            ))}
          </RadioGroup>
        </div>

        <div>
          <h2 className="text-sm font-semibold mb-3">Percentile line</h2>
          <Select value={String(percentile)} onValueChange={(v) => setPercentile(Number(v))}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PERCENTILE_TABLE_VALUES.map((p) => (
                <SelectItem key={p} value={String(p)}>
                  {ordinal(p)} percentile
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <h2 className="text-sm font-semibold mb-3">Shift patterns</h2>
          <div className="space-y-2">
            {SHIFT_PATTERNS.map((p) => (
              <div key={p.key} className="flex items-center gap-2">
                <Checkbox
                  id={`shift-${p.key}`}
                  checked={enabledShiftPatterns.has(p.key)}
                  onCheckedChange={() => toggleShiftPattern(p.key)}
                />
                <Label htmlFor={`shift-${p.key}`} className="font-normal">
                  {p.label}
                </Label>
              </div>
            ))}
          </div>
        </div>

        <div>
          <h2 className="text-sm font-semibold mb-3">Other shrinkage</h2>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={0}
              max={95}
              step={1}
              value={otherShrinkagePct}
              onChange={(e) => setOtherShrinkagePct(Number(e.target.value))}
              className="w-20"
            />
            <span className="text-sm text-muted-foreground">%</span>
          </div>
        </div>
        </>
        )}
      </aside>

      <main className="min-w-0 flex-1 p-8 space-y-6">
        <div>
          <h1 className="text-2xl font-bold">Peak Management Dashboard</h1>
          <p className="text-muted-foreground">COS skilled calls — daily trends by skill</p>
        </div>

        {error && (
          <Card className="border-destructive">
            <CardContent className="text-destructive pt-6">{error}</CardContent>
          </Card>
        )}

        <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="calls">Calls</TabsTrigger>
          <TabsTrigger value="chat">Chat</TabsTrigger>
          <TabsTrigger value="trends">Trends</TabsTrigger>
        </TabsList>
        <TabsContent value="calls" className="mt-6 space-y-6">

        <div className="grid grid-cols-4 gap-4">
          <KpiCard
            label="Total Calls"
            value={kpis.totalCalls.toLocaleString()}
            loading={loading}
            deltaPct={pctChange(kpis.totalCalls, prevKpis.totalCalls)}
            deltaLoading={prevLoading}
            lowerIsBetter
          />
          <KpiCard
            label="Total Handle Time"
            value={`${Math.round(kpis.totalHandleTimeSeconds / 3600).toLocaleString()} h`}
            loading={loading}
            deltaPct={pctChange(kpis.totalHandleTimeSeconds, prevKpis.totalHandleTimeSeconds)}
            deltaLoading={prevLoading}
            lowerIsBetter
          />
          <KpiCard
            label="Abandon Rate"
            value={`${kpis.abandonmentRatePct.toFixed(1)}%`}
            loading={loading}
            deltaPct={pctChange(kpis.abandonmentRatePct, prevKpis.abandonmentRatePct)}
            deltaLoading={prevLoading}
            lowerIsBetter
          />
          <KpiCard
            label="Max Headcount"
            value={(peakHeadcountPoint?.headcount ?? 0).toLocaleString()}
            loading={intradayLoading}
            deltaPct={pctChange(peakHeadcountPoint?.headcount ?? 0, prevMaxHeadcount)}
            deltaLoading={prevIntradayLoading}
            lowerIsBetter
          />
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{METRICS[metric]} by 15-Minute Interval — Scatter</CardTitle>
          </CardHeader>
          <CardContent>
            {intradayError && <p className="text-sm text-destructive mb-2">{intradayError}</p>}
            {intradayLoading ? (
              <Skeleton className="h-[400px] w-full" />
            ) : (
              <ChartContainer config={chartConfig} className="h-[400px] w-full">
                <ScatterChart margin={{ left: 12, right: 12 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="time"
                    type="category"
                    allowDuplicatedCategory={false}
                    ticks={timeTicks}
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    interval={7}
                  />
                  <YAxis
                    dataKey="value"
                    type="number"
                    domain={[0, Math.max(1, Math.ceil(unfilteredMaxValue * 1.1))]}
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    width={40}
                  />
                  <YAxis
                    yAxisId={HEADCOUNT_AXIS_ID}
                    orientation="right"
                    type="number"
                    domain={[0, Math.max(1, Math.ceil(unfilteredMaxHeadcount * 1.15))]}
                    allowDecimals={false}
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    width={40}
                    stroke="#2563eb"
                  />
                  <YAxis
                    yAxisId={ABANDON_RATE_AXIS_ID}
                    orientation="right"
                    type="number"
                    domain={[0, Math.max(1, unfilteredMaxAbandonRate * 1.3)]}
                    hide
                  />
                  <ScatterDensityBackground chartData={chartData} chartDays={chartDays} />
                  <Legend
                    content={() => (
                      <div className="flex items-center justify-center gap-4 pt-2 text-xs text-foreground">
                        <span className="flex items-center gap-1.5">
                          <span
                            className="inline-block h-0.5 w-4"
                            style={{ backgroundColor: PERCENTILE_LINE_COLOR }}
                          />
                          {ordinal(percentile)} percentile trend
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className="inline-block h-0.5 w-4" style={{ backgroundColor: "#2563eb" }} />
                          Headcount projection
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span
                            className="inline-block h-0.5 w-4"
                            style={{ backgroundColor: ABANDON_RATE_LINE_COLOR }}
                          />
                          Abandon rate
                        </span>
                      </div>
                    )}
                  />
                  <ChartTooltip content={<ScatterTooltipContent />} shared={false} cursor={{ strokeDasharray: "3 3" }} />
                  <Scatter
                    data={allScatterPoints}
                    dataKey="value"
                    shape={scatterDotShape}
                    isAnimationActive={false}
                  />
                  <ScatterPercentileLine chartData={chartData} chartDays={chartDays} percentile={percentile} />
                  <Line
                    data={headcountData}
                    dataKey="headcount"
                    yAxisId={HEADCOUNT_AXIS_ID}
                    type="monotone"
                    stroke={HEADCOUNT_LINE_COLOR}
                    strokeWidth={2}
                    dot={false}
                    legendType="none"
                    isAnimationActive={false}
                  />
                  <Scatter
                    data={headcountData}
                    dataKey="headcount"
                    yAxisId={HEADCOUNT_AXIS_ID}
                    shape={lineHoverShape}
                    isAnimationActive={false}
                  />
                  <Line
                    data={abandonRateData}
                    dataKey="abandonRate"
                    yAxisId={ABANDON_RATE_AXIS_ID}
                    type="monotone"
                    stroke={ABANDON_RATE_LINE_COLOR}
                    strokeWidth={2}
                    dot={false}
                    legendType="none"
                    isAnimationActive={false}
                  />
                  <Scatter
                    data={abandonRateData}
                    dataKey="abandonRate"
                    yAxisId={ABANDON_RATE_AXIS_ID}
                    shape={lineHoverShape}
                    isAnimationActive={false}
                  />
                  {peakHeadcountPoint && (
                    <ReferenceDot
                      x={peakHeadcountPoint.time}
                      y={peakHeadcountPoint.headcount}
                      yAxisId={HEADCOUNT_AXIS_ID}
                      r={4}
                      fill="#2563eb"
                      stroke="white"
                      strokeWidth={1.5}
                      label={{
                        value: `${peakHeadcountPoint.headcount} @ ${peakHeadcountPoint.time}`,
                        position: "top",
                        fill: "#2563eb",
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    />
                  )}
                </ScatterChart>
              </ChartContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Headcount by Day of Week</CardTitle>
          </CardHeader>
          <CardContent>
            {intradayError && <p className="text-sm text-destructive mb-2">{intradayError}</p>}
            {intradayLoading ? (
              <Skeleton className="h-[280px] w-full" />
            ) : (
              <table className="w-full table-fixed caption-bottom" onMouseLeave={() => setHoveredCell(null)}>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10 px-1 text-xs">Day</TableHead>
                    {weekdayHeadcountTableRows.map((row) => (
                      <TableHead
                        key={row.time}
                        className={cn(
                          "h-auto p-0 pb-1 align-bottom",
                          hoveredCell?.time === row.time && "bg-muted"
                        )}
                      >
                        <span
                          className={cn(
                            "mx-auto block w-fit rotate-180 text-[10px] font-medium [writing-mode:vertical-rl]",
                            hoveredCell?.time === row.time && "font-bold"
                          )}
                        >
                          {row.time}
                        </span>
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {WEEKDAYS.map((w) => (
                    <TableRow key={w.value}>
                      <TableCell
                        className={cn(
                          "px-1 text-xs text-muted-foreground",
                          hoveredCell?.day === w.value && "bg-muted font-semibold text-foreground"
                        )}
                      >
                        {w.label}
                      </TableCell>
                      {weekdayHeadcountTableRows.map((row) => {
                        const value = row.values[w.value];
                        const t = weekdayHeadcountTableMax > 0 ? value / weekdayHeadcountTableMax : 0;
                        const isCross =
                          hoveredCell !== null &&
                          (hoveredCell.day === w.value || hoveredCell.time === row.time);
                        return (
                          <TableCell
                            key={row.time}
                            className="p-0 py-1.5 text-center text-[10px] tabular-nums"
                            style={{
                              backgroundColor: `rgb(${heatColorRgb(t).join(",")})`,
                              boxShadow: isCross ? "inset 0 0 0 999px rgba(0,0,0,0.18)" : undefined,
                            }}
                            onMouseEnter={() => setHoveredCell({ day: w.value, time: row.time })}
                          >
                            {value}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))}
                </TableBody>
              </table>
            )}
          </CardContent>
        </Card>

        {SHOW_LINE_CHART && (
          <Card>
            <CardHeader>
              <CardTitle>{METRICS[metric]} by 15-Minute Interval</CardTitle>
            </CardHeader>
            <CardContent>
              {intradayError && <p className="text-sm text-destructive mb-2">{intradayError}</p>}
              {intradayLoading ? (
                <Skeleton className="h-[400px] w-full" />
              ) : (
                <ChartContainer config={chartConfig} className="h-[400px] w-full">
                  <LineChart data={chartData} margin={{ left: 12, right: 12 }}>
                    <CartesianGrid vertical={false} />
                    <XAxis
                      dataKey="time"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                      interval={7}
                    />
                    <YAxis tickLine={false} axisLine={false} tickMargin={8} width={40} />
                    <ChartTooltip content={<ChartTooltipContent />} />
                    {chartDays.map((day) => (
                      <Line
                        key={day}
                        dataKey={day}
                        type="monotone"
                        stroke={`var(--color-${day})`}
                        strokeWidth={1.5}
                        dot={false}
                        connectNulls
                      />
                    ))}
                  </LineChart>
                </ChartContainer>
              )}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Max headcount by call volume percentile</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Percentile</TableHead>
                  <TableHead className="text-right">Total Calls</TableHead>
                  <TableHead className="text-right">Total Handle Time (s)</TableHead>
                  <TableHead className="text-right">Max Headcount</TableHead>
                  <TableHead className="text-right">% Reduction</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {percentileHeadcountTable.map((row) => (
                  <TableRow
                    key={row.percentile}
                    className={row.percentile === percentile ? "bg-muted/50" : undefined}
                  >
                    <TableCell>{ordinal(row.percentile)}</TableCell>
                    <TableCell className="text-right">{Math.round(row.totalCalls).toLocaleString()}</TableCell>
                    <TableCell className="text-right">
                      {Math.round(row.totalHandleTimeSeconds).toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right">{row.maxHeadcount}</TableCell>
                    <TableCell className="text-right">{row.pctReduction.toFixed(1)}%</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        </TabsContent>
        <TabsContent value="chat" className="mt-6 space-y-6">

        {chatError && (
          <Card className="border-destructive">
            <CardContent className="text-destructive pt-6">{chatError}</CardContent>
          </Card>
        )}

        <div className="grid grid-cols-4 gap-4">
          <KpiCard
            label="% Chat vs Inbound Client Calls"
            value={`${chatKpis.chatSharePct.toFixed(1)}%`}
            loading={chatLoading}
            deltaPct={pctChange(chatKpis.chatSharePct, prevChatKpis.chatSharePct)}
            deltaLoading={prevChatLoading}
          />
          <KpiCard
            label="Chat Volume"
            value={chatKpis.chatCount.toLocaleString()}
            loading={chatLoading}
            deltaPct={pctChange(chatKpis.chatCount, prevChatKpis.chatCount)}
            deltaLoading={prevChatLoading}
          />
          <KpiCard
            label="Avg Reply Time"
            value={
              chatKpis.avgReplySeconds != null ? `${(chatKpis.avgReplySeconds / 60).toFixed(1)} min` : "—"
            }
            loading={chatLoading}
            deltaPct={
              chatKpis.avgReplySeconds != null && prevChatKpis.avgReplySeconds != null
                ? pctChange(chatKpis.avgReplySeconds, prevChatKpis.avgReplySeconds)
                : null
            }
            deltaLoading={prevChatLoading}
            lowerIsBetter
          />
          <KpiCard
            label="Avg Close Time"
            value={chatKpis.avgCloseMinutes != null ? formatMinutesDuration(chatKpis.avgCloseMinutes) : "—"}
            loading={chatLoading}
            deltaPct={
              chatKpis.avgCloseMinutes != null && prevChatKpis.avgCloseMinutes != null
                ? pctChange(chatKpis.avgCloseMinutes, prevChatKpis.avgCloseMinutes)
                : null
            }
            deltaLoading={prevChatLoading}
            lowerIsBetter
          />
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Chat vs Inbound Client Calls</CardTitle>
          </CardHeader>
          <CardContent>
            {chatLoading ? (
              <Skeleton className="h-[350px] w-full" />
            ) : (
              <ChartContainer config={CHAT_VOLUME_CHART_CONFIG} className="h-[350px] w-full">
                <ComposedChart data={chatChartData} margin={{ left: 12, right: 12 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="date"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    tickFormatter={(v: string) => format(parseISODateLocal(v), "MMM d")}
                  />
                  <YAxis tickLine={false} axisLine={false} tickMargin={8} width={45} />
                  <YAxis
                    yAxisId={CHAT_SHARE_AXIS_ID}
                    orientation="right"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    width={45}
                    unit="%"
                    stroke="var(--color-chatShare)"
                  />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar
                    dataKey="calls"
                    stackId="contacts"
                    fill="var(--color-calls)"
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="chats"
                    stackId="contacts"
                    fill="var(--color-chats)"
                    isAnimationActive={false}
                  />
                  <Line
                    dataKey="chatShare"
                    yAxisId={CHAT_SHARE_AXIS_ID}
                    type="monotone"
                    stroke="var(--color-chatShare)"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    dataKey="contactRate"
                    yAxisId={CHAT_SHARE_AXIS_ID}
                    type="monotone"
                    stroke="var(--color-contactRate)"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    dataKey="callAbandonRate"
                    yAxisId={CHAT_SHARE_AXIS_ID}
                    type="monotone"
                    stroke="var(--color-callAbandonRate)"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ChartContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Reply &amp; Close Times by Day</CardTitle>
          </CardHeader>
          <CardContent>
            {chatLoading ? (
              <Skeleton className="h-[350px] w-full" />
            ) : (
              <ChartContainer config={CHAT_TIME_CHART_CONFIG} className="h-[350px] w-full">
                <ComposedChart data={chatChartData} margin={{ left: 12, right: 12 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="date"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    tickFormatter={(v: string) => format(parseISODateLocal(v), "MMM d")}
                  />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    width={45}
                    unit="m"
                    stroke="var(--color-replyMinutes)"
                  />
                  <YAxis
                    yAxisId={CHAT_CLOSE_AXIS_ID}
                    orientation="right"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    width={45}
                    unit="h"
                    stroke="var(--color-closeHours)"
                  />
                  <YAxis
                    yAxisId={CHAT_REPLY1MIN_AXIS_ID}
                    orientation="right"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    width={45}
                    unit="%"
                    domain={[0, 100]}
                    stroke="var(--color-replied1MinPct)"
                  />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar
                    dataKey="replied1MinPct"
                    yAxisId={CHAT_REPLY1MIN_AXIS_ID}
                    stackId="replyBucket"
                    fill="var(--color-replied1MinPct)"
                    opacity={0.6}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="replied1to5MinPct"
                    yAxisId={CHAT_REPLY1MIN_AXIS_ID}
                    stackId="replyBucket"
                    fill="var(--color-replied1to5MinPct)"
                    opacity={0.6}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="repliedOver5MinPct"
                    yAxisId={CHAT_REPLY1MIN_AXIS_ID}
                    stackId="replyBucket"
                    fill="var(--color-repliedOver5MinPct)"
                    opacity={0.6}
                    isAnimationActive={false}
                  />
                  <Line
                    dataKey="replyMinutes"
                    type="monotone"
                    stroke="var(--color-replyMinutes)"
                    strokeWidth={2}
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                  <Line
                    dataKey="closeHours"
                    yAxisId={CHAT_CLOSE_AXIS_ID}
                    type="monotone"
                    stroke="var(--color-closeHours)"
                    strokeWidth={2}
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ChartContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>First-Time Chat Users by Day</CardTitle>
          </CardHeader>
          <CardContent>
            {firstTimeChatLoading ? (
              <Skeleton className="h-[350px] w-full" />
            ) : firstTimeChatError ? (
              <p className="text-sm text-destructive">{firstTimeChatError}</p>
            ) : (
              <ChartContainer config={FIRST_TIME_CHAT_CHART_CONFIG} className="h-[350px] w-full">
                <ComposedChart data={firstTimeChatRows} margin={{ left: 12, right: 12 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="callDate"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    tickFormatter={(v: string) => format(parseISODateLocal(v), "MMM d")}
                  />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    width={40}
                    allowDecimals={false}
                    stroke="var(--color-firstTimeUsers)"
                  />
                  <YAxis
                    yAxisId={FIRST_TIME_CUMULATIVE_AXIS_ID}
                    orientation="right"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    width={50}
                    allowDecimals={false}
                    stroke="var(--color-cumulativeUsers)"
                  />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar
                    dataKey="firstTimeUsers"
                    fill="var(--color-firstTimeUsers)"
                    opacity={0.7}
                    isAnimationActive={false}
                  />
                  <Line
                    dataKey="cumulativeUsers"
                    yAxisId={FIRST_TIME_CUMULATIVE_AXIS_ID}
                    type="monotone"
                    stroke="var(--color-cumulativeUsers)"
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ChartContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Unique Restaurants by Channel</CardTitle>
          </CardHeader>
          <CardContent>
            {channelMixLoading ? (
              <Skeleton className="h-[200px] w-full" />
            ) : channelMixError ? (
              <p className="text-sm text-destructive">{channelMixError}</p>
            ) : channelMix.length > 0 ? (
              <ChartContainer config={CHANNEL_MIX_CHART_CONFIG} className="h-[300px] w-full">
                <ComposedChart data={channelMix} margin={{ left: 12, right: 12, top: 8, bottom: 8 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="weekStart"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    tickFormatter={(v: string) => format(parseISODateLocal(v), "MMM d")}
                  />
                  <YAxis tickLine={false} axisLine={false} tickMargin={8} width={40} unit="%" domain={[0, 100]} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar dataKey="callOnly" stackId="ch" fill="var(--color-callOnly)" isAnimationActive={false} />
                  <Bar dataKey="chatOnly" stackId="ch" fill="var(--color-chatOnly)" isAnimationActive={false} />
                  <Bar dataKey="both" stackId="ch" fill="var(--color-both)" isAnimationActive={false} />
                </ComposedChart>
              </ChartContainer>
            ) : null}
          </CardContent>
        </Card>

        </TabsContent>

        <TabsContent value="trends" className="mt-6 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>COS Call Volume by Week (YTD)</CardTitle>
            </CardHeader>
            <CardContent>
              {weeklyCallLoading ? (
                <Skeleton className="h-[400px] w-full" />
              ) : weeklyCallError ? (
                <p className="text-sm text-destructive">{weeklyCallError}</p>
              ) : (
                <ChartContainer config={WEEKLY_CALL_TREND_CHART_CONFIG} className="h-[400px] w-full">
                  <ComposedChart data={weeklyCallRowsFiltered} margin={{ left: 12, right: 12 }}>
                    <CartesianGrid vertical={false} />
                    <XAxis
                      dataKey="weekStart"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                      tickFormatter={(v: string) => format(parseISODateLocal(v), "MMM d")}
                    />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                      width={50}
                      allowDecimals={false}
                    />
                    <YAxis
                      yAxisId={WEEKLY_CALLS_PER_ORDER_AXIS_ID}
                      orientation="right"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                      width={45}
                      unit="%"
                      stroke="var(--color-callsPerOrderPct)"
                    />
                    <ChartTooltip content={<ChartTooltipContent />} />
                    <ChartLegend content={<ChartLegendContent />} />
                    {trendsSkills.has("client") && <Bar dataKey="client" stackId="calls" fill="var(--color-client)" isAnimationActive={false} />}
                    {trendsSkills.has("chinese_assistant") && <Bar dataKey="chinese_assistant" stackId="calls" fill="var(--color-chinese_assistant)" isAnimationActive={false} />}
                    <Line dataKey="callTrend" yAxisId={WEEKLY_CALLS_PER_ORDER_AXIS_ID} type="linear" stroke={TREND_LINE_COLOR} strokeWidth={2} strokeDasharray="4 3" dot={false} isAnimationActive={false} legendType="none" />
                    <Line
                      dataKey="callsPerOrderPct"
                      yAxisId={WEEKLY_CALLS_PER_ORDER_AXIS_ID}
                      type="monotone"
                      stroke="var(--color-callsPerOrderPct)"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ChartContainer>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>COS Call Hours by Week (YTD)</CardTitle>
            </CardHeader>
            <CardContent>
              {weeklyHoursLoading ? (
                <Skeleton className="h-[400px] w-full" />
              ) : weeklyHoursError ? (
                <p className="text-sm text-destructive">{weeklyHoursError}</p>
              ) : (
                <ChartContainer config={WEEKLY_CALL_HOURS_CHART_CONFIG} className="h-[400px] w-full">
                  <ComposedChart data={weeklyHoursRowsFiltered} margin={{ left: 12, right: 12 }}>
                    <CartesianGrid vertical={false} />
                    <XAxis
                      dataKey="weekStart"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                      tickFormatter={(v: string) => format(parseISODateLocal(v), "MMM d")}
                    />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                      width={50}
                      tickFormatter={(v: number) => `${v}h`}
                    />
                    <YAxis
                      yAxisId={WEEKLY_AVG_HANDLE_AXIS_ID}
                      orientation="right"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                      width={50}
                      unit=" sec"
                      stroke="var(--color-avgTalkTimeSec)"
                    />
                    <ChartTooltip content={<ChartTooltipContent />} />
                    <ChartLegend content={<ChartLegendContent />} />
                    {trendsSkills.has("client") && <Bar dataKey="clientHours" stackId="hours" fill="var(--color-clientHours)" isAnimationActive={false} />}
                    {trendsSkills.has("chinese_assistant") && <Bar dataKey="chineseAssistantHours" stackId="hours" fill="var(--color-chineseAssistantHours)" isAnimationActive={false} />}
                    <Line dataKey="hoursTrend" type="linear" stroke={TREND_LINE_COLOR} strokeWidth={2} strokeDasharray="4 3" dot={false} isAnimationActive={false} legendType="none" />
                    <Line
                      dataKey="avgTalkTimeSec"
                      yAxisId={WEEKLY_AVG_HANDLE_AXIS_ID}
                      type="monotone"
                      stroke="var(--color-avgTalkTimeSec)"
                      strokeWidth={2}
                      dot={false}
                      connectNulls
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ChartContainer>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>CA Calls — Issue Category by Week (YTD)</CardTitle>
            </CardHeader>
            <CardContent>
              {caIssueLoading ? (
                <Skeleton className="h-[400px] w-full" />
              ) : caIssueError ? (
                <p className="text-sm text-destructive">{caIssueError}</p>
              ) : caIssueData.rows.length > 0 ? (() => {
                const config: ChartConfig = {
                  ...Object.fromEntries(caIssueData.categories.map((cat) => [cat, { label: caIssueCategoryLabel(cat), color: caIssueCategoryColor(cat) }])),
                  issueTrend: { label: "Trend", color: TREND_LINE_COLOR },
                };
                return (
                  <ChartContainer config={config} className="h-[400px] w-full">
                    <ComposedChart data={caIssueRowsFiltered} margin={{ left: 12, right: 12 }}>
                      <CartesianGrid vertical={false} />
                      <XAxis
                        dataKey="weekStart"
                        tickLine={false}
                        axisLine={false}
                        tickMargin={8}
                        tickFormatter={(v: string) => format(parseISODateLocal(v), "MMM d")}
                      />
                      <YAxis tickLine={false} axisLine={false} tickMargin={8} width={55} allowDecimals={false} />
                      <ChartTooltip content={<ChartTooltipContent />} />
                      <ChartLegend content={<ChartLegendContent />} />
                      {caIssueData.categories.map((cat) => (
                        <Bar key={cat} dataKey={cat} stackId="issues" fill={caIssueCategoryColor(cat)} isAnimationActive={false} />
                      ))}
                      <Line dataKey="issueTrend" type="linear" stroke={TREND_LINE_COLOR} strokeWidth={2} strokeDasharray="4 3" dot={false} isAnimationActive={false} legendType="none" />
                    </ComposedChart>
                  </ChartContainer>
                );
              })() : null}
            </CardContent>
          </Card>
        </TabsContent>

        </Tabs>
      </main>
    </div>
  );
}

// Percentage change vs. a comparison value — null when the comparison has
// no baseline to divide by (previous period had zero).
function pctChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

function KpiCard({
  label,
  value,
  loading,
  deltaPct,
  deltaLoading,
  lowerIsBetter,
}: {
  label: string;
  value: string;
  loading: boolean;
  deltaPct?: number | null;
  deltaLoading?: boolean;
  // For metrics like reply/close/abandon time where a decrease is the
  // improvement — flips which direction renders green vs. red.
  lowerIsBetter?: boolean;
}) {
  const isImprovement = deltaPct != null && (lowerIsBetter ? deltaPct <= 0 : deltaPct >= 0);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-8 w-24" />
        ) : (
          <div className="space-y-1">
            <CardTitle className="text-2xl">{value}</CardTitle>
            {deltaPct !== undefined &&
              (deltaLoading ? (
                <Skeleton className="h-4 w-24" />
              ) : deltaPct === null ? (
                <p className="text-xs text-muted-foreground">vs previous period: n/a</p>
              ) : (
                <p className={cn("text-xs", isImprovement ? "text-emerald-600" : "text-red-600")}>
                  {deltaPct >= 0 ? "▲" : "▼"} {Math.abs(deltaPct).toFixed(1)}% vs previous period
                </p>
              ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
