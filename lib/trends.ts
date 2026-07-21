import { runQuery } from "./snowflake";

// CALL_SKILLS_REQUIRED is a "; "-delimited text list of skill flags on
// PROD_WONDERS_LAKE.CALL_CENTER.CALLS, e.g. "chinese; new_customer".
// These are the three skills the dashboard tracks.
export const SKILLS = {
  chinese: "Chinese",
  client: "Client",
  chinese_assistant: "Chinese Assistant",
} as const;

export type SkillKey = keyof typeof SKILLS;

export const SLA_THRESHOLD_SECONDS = 30;

// Chart x-axis starts here — calls before this time are outside hours of
// operation for these skills and just add empty leading buckets.
export const INTRADAY_CHART_START_TIME = "10:30:00";

// Operating-hours window (in minutes since midnight) used to adjust chat
// reply/close times — see the comment above CHAT_SQL.
const OPS_HOURS_START_MINUTES = 10 * 60 + 30; // 10:30
const OPS_HOURS_END_MINUTES = 23 * 60 + 45; // 23:45

export type DailyTrendRow = {
  callDate: string; // YYYY-MM-DD
  skill: SkillKey;
  skillLabel: string;
  totalCalls: number;
  abandonedCalls: number;
  callsWithinSla: number;
  avgHandleTimeSeconds: number | null;
  abandonmentRatePct: number;
  slaPct: number;
};

const SQL_TEMPLATE = `
with base as (
    select
        hoop_date as call_date,
        call_status,
        call_wait_in_seconds,
        call_duration_in_seconds,
        wrap_up_time_in_seconds,
        ';' || replace(call_skills_required, '; ', ';') || ';' as skills_norm
    from prod_wonders_lake.call_center.calls
    where hoop_date between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
      and call_skills_required is not null
      and is_within_hoop
)
{skillSelects}
order by call_date, skill
`;

const SKILL_SELECT_TEMPLATE = (skillKey: string) => `
select
    to_varchar(call_date, 'YYYY-MM-DD') as call_date,
    '${skillKey}' as skill,
    count(*) as total_calls,
    count_if(call_status = 'abandoned') as abandoned_calls,
    count_if(call_status = 'finished' and call_wait_in_seconds <= ${SLA_THRESHOLD_SECONDS}) as calls_within_sla,
    avg(case when call_status = 'finished'
             then call_duration_in_seconds + wrap_up_time_in_seconds end) as avg_handle_time_seconds
from base
where skills_norm like '%;${skillKey};%'
group by call_date
`;

export type IntradayTrendRow = {
  callDate: string; // YYYY-MM-DD
  timeLabel: string; // HH:MI, 15-minute bucket start
  skill: SkillKey;
  skillLabel: string;
  totalCalls: number;
  abandonedCalls: number;
  callsWithinSla: number;
  avgHandleTimeSeconds: number | null;
  abandonmentRatePct: number;
  slaPct: number;
};

// TIME_INTERVAL on CALL_CENTER.CALLS is already bucketed to 15-minute
// intervals (seconds since midnight, e.g. 32400 = 09:00).
const INTRADAY_SQL_TEMPLATE = `
with base as (
    select
        hoop_date as call_date,
        time_interval,
        call_status,
        call_wait_in_seconds,
        call_duration_in_seconds,
        wrap_up_time_in_seconds,
        ';' || replace(call_skills_required, '; ', ';') || ';' as skills_norm
    from prod_wonders_lake.call_center.calls
    where hoop_date between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
      and call_skills_required is not null
      and is_within_hoop
      and time_interval >= to_time('${INTRADAY_CHART_START_TIME}')
)
{skillSelects}
order by call_date, time_label, skill
`;

const INTRADAY_SKILL_SELECT_TEMPLATE = (skillKey: string) => `
select
    to_varchar(call_date, 'YYYY-MM-DD') as call_date,
    to_varchar(time_interval, 'HH24:MI') as time_label,
    '${skillKey}' as skill,
    count(*) as total_calls,
    count_if(call_status = 'abandoned') as abandoned_calls,
    count_if(call_status = 'finished' and call_wait_in_seconds <= ${SLA_THRESHOLD_SECONDS}) as calls_within_sla,
    avg(case when call_status = 'finished'
             then call_duration_in_seconds + wrap_up_time_in_seconds end) as avg_handle_time_seconds
from base
where skills_norm like '%;${skillKey};%'
group by call_date, time_interval
`;

export async function fetchIntradayTrends(startDate: string, endDate: string): Promise<IntradayTrendRow[]> {
  const skillSelects = (Object.keys(SKILLS) as SkillKey[])
    .map((key) => INTRADAY_SKILL_SELECT_TEMPLATE(key))
    .join("\nunion all\n");
  const sql = INTRADAY_SQL_TEMPLATE.replace("{skillSelects}", skillSelects);

  const { columns, rows } = await runQuery(sql, {
    "1": { type: "TEXT", value: startDate },
    "2": { type: "TEXT", value: endDate },
  }, 120);

  const idx = (name: string) => columns.findIndex((c) => c.toLowerCase() === name);
  const iDate = idx("call_date");
  const iTime = idx("time_label");
  const iSkill = idx("skill");
  const iTotal = idx("total_calls");
  const iAbandoned = idx("abandoned_calls");
  const iSla = idx("calls_within_sla");
  const iAht = idx("avg_handle_time_seconds");

  return rows.map((row) => {
    const totalCalls = Number(row[iTotal]);
    const abandonedCalls = Number(row[iAbandoned]);
    const callsWithinSla = Number(row[iSla]);
    const skill = row[iSkill] as SkillKey;
    return {
      callDate: row[iDate],
      timeLabel: row[iTime],
      skill,
      skillLabel: SKILLS[skill],
      totalCalls,
      abandonedCalls,
      callsWithinSla,
      avgHandleTimeSeconds: row[iAht] != null ? Number(row[iAht]) : null,
      abandonmentRatePct: totalCalls > 0 ? Math.round((abandonedCalls / totalCalls) * 10000) / 100 : 0,
      slaPct: totalCalls > 0 ? Math.round((callsWithinSla / totalCalls) * 10000) / 100 : 0,
    };
  });
}

export type ChatTrendRow = {
  callDate: string; // YYYY-MM-DD
  chatCount: number;
  avgReplySeconds: number | null;
  avgCloseMinutes: number | null;
  inboundClientCalls: number; // client skill only — for the chat/call volume comparison
  cosInboundCalls: number; // all 3 COS skills, hours-of-operation only — abandon-rate denominator
  cosAbandonedCalls: number;
  totalOrders: number;
};

// WIRA_TASKS has no populated intent/sub_intent for live chat conversations
// (those fields are only used for a separate, non-chat task population) —
// task_title is the only signal available, and most of it is auto-generated
// boilerplate for a handful of recurring request flows. Classify by
// matching those known title patterns; anything else (including the ~70%
// of chats that are freeform, untitled conversation) falls into "other".
export const CHAT_REQUEST_TYPES = [
  { key: "menu_update", label: "Menu Update" },
  { key: "item_availability", label: "Item Availability Update" },
  { key: "order_recording", label: "Order Recording Request" },
  { key: "enable_answering_service", label: "Enable Answering Service" },
  { key: "other", label: "Other / General" },
] as const;

export type ChatRequestTypeKey = (typeof CHAT_REQUEST_TYPES)[number]["key"];

const CHAT_REQUEST_TYPE_CASE_SQL = `
    case
        when t.task_title ilike 'Menu update request%' then 'menu_update'
        when t.task_title ilike 'Update Item Availability%' then 'item_availability'
        when t.task_title ilike 'Request Order Recording%' or t.task_title ilike '%录音%' then 'order_recording'
        when t.task_title ilike 'Please enable the answering service%' then 'enable_answering_service'
        else 'other'
    end`;

// Inbound Wira conversations (chat channel) per day, alongside inbound
// client-skill calls for channel-share comparison, and total submitted
// orders for that day (contact-rate denominator — most orders are
// self-service with no chat/call at all).
//
// Reply/close time are recomputed from raw timestamps rather than using the
// table's precomputed FIRST_RESPONSE_TIME_SECONDS /
// FIRST_RESPONSE_TIME_MINUTES_TO_CLOSED: a chat whose first client message
// arrives outside operating hours (e.g. overnight) shouldn't have its
// "waiting" clock start until agents are actually online, so the timer's
// effective start is pushed forward to the next operating-hours open
// (matching INTRADAY_CHART_START_TIME/OPS_HOURS_END_MINUTES) instead of the
// raw message timestamp. Chat volume itself is untouched — every inbound
// chat still counts, regardless of when it arrived.
//
// IMPORTANT PERFORMANCE NOTE: INT_CORE__WIRA_FIRST_RESPONSE_TIME is a VIEW
// that recomputes first-response/close metrics from raw event logs (message
// history, status changes) on every query — it is NOT a materialized table.
// Its cost (~35-45s, measured) is dominated by that recomputation and is
// the same whether or not a date filter is applied, because the view's
// internal logic (joins + per-conversation aggregation over the full event
// history) can't be pushed down through an outer WHERE on ticket_created_at.
// So there is no SQL-level filter that makes this query fast per-request.
//
// Instead: fetch the entire (unfiltered, but still relatively small —
// low thousands of rows) conversation-level dataset ONCE, cache it in
// memory, and do all date-range/request-type filtering and per-day
// aggregation in JS on every subsequent call. This turns "~40s every
// request" into "~40s once per CHAT_CACHE_TTL_MS window, then <5ms after."
const CHAT_CACHE_TTL_MS = 10 * 60 * 1000;

type ChatConversationRow = {
  callDate: string; // YYYY-MM-DD, from ticket_created_at_est
  requestType: ChatRequestTypeKey;
  replySeconds: number | null; // null when no agent reply yet
  closeMinutes: number | null;
};

let chatConversationsCache: { data: ChatConversationRow[]; fetchedAt: number } | null = null;
let chatConversationsInFlight: Promise<ChatConversationRow[]> | null = null;

const CHAT_CONVERSATIONS_SQL = `
with base as (
    select
        f.ticket_created_at_est,
        f.first_agent_reply_time_est,
        t.closed_at_est,
${CHAT_REQUEST_TYPE_CASE_SQL} as request_type,
        case
            when date_part('hour', f.first_client_message_time_est) * 60
                 + date_part('minute', f.first_client_message_time_est) < ${OPS_HOURS_START_MINUTES}
                then dateadd('minute', ${OPS_HOURS_START_MINUTES}, date_trunc('day', f.first_client_message_time_est))
            when date_part('hour', f.first_client_message_time_est) * 60
                 + date_part('minute', f.first_client_message_time_est) >= ${OPS_HOURS_END_MINUTES}
                then dateadd('minute', ${OPS_HOURS_START_MINUTES}, dateadd('day', 1, date_trunc('day', f.first_client_message_time_est)))
            else f.first_client_message_time_est
        end as effective_start
    from prod_wonders_lake.intermediate.int_core__wira_first_response_time f
    left join prod_wonders_lake.core.wira_tasks t on t.task_id = f.task_wid
    where f.conversation_direction = 'inbound'
)
select
    to_varchar(date(ticket_created_at_est), 'YYYY-MM-DD') as call_date,
    request_type,
    greatest(0, datediff('second', effective_start, first_agent_reply_time_est)) as reply_seconds,
    case when closed_at_est is not null
        then greatest(0, datediff('second', effective_start, closed_at_est)) / 60.0
    end as close_minutes
from base
`;

async function getChatConversations(): Promise<ChatConversationRow[]> {
  const now = Date.now();
  if (chatConversationsCache && now - chatConversationsCache.fetchedAt < CHAT_CACHE_TTL_MS) {
    return chatConversationsCache.data;
  }
  // Coalesce concurrent requests that land during a cache refresh into one
  // Snowflake call instead of each firing its own ~40s query.
  if (chatConversationsInFlight) return chatConversationsInFlight;

  chatConversationsInFlight = (async () => {
    const { columns, rows } = await runQuery(CHAT_CONVERSATIONS_SQL, undefined, 120);
    const idx = (name: string) => columns.findIndex((c) => c.toLowerCase() === name);
    const iDate = idx("call_date");
    const iType = idx("request_type");
    const iReply = idx("reply_seconds");
    const iClose = idx("close_minutes");

    const data = rows.map((row) => ({
      callDate: row[iDate],
      requestType: row[iType] as ChatRequestTypeKey,
      replySeconds: row[iReply] != null ? Number(row[iReply]) : null,
      closeMinutes: row[iClose] != null ? Number(row[iClose]) : null,
    }));
    chatConversationsCache = { data, fetchedAt: Date.now() };
    return data;
  })();

  try {
    return await chatConversationsInFlight;
  } finally {
    chatConversationsInFlight = null;
  }
}

// Calls and orders are cheap, well-pruned queries (~1-1.5s each, measured)
// against real tables, so they're queried fresh per request with the
// caller's date range rather than cached.
const CALLS_AND_ORDERS_SQL = `
with calls as (
    select
        to_varchar(hoop_date, 'YYYY-MM-DD') as call_date,
        count(*) as inbound_client_calls
    from prod_wonders_lake.call_center.calls
    where hoop_date between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
      and call_type = 'inbound_call'
      and call_skills_required is not null
      and is_within_hoop
      and ';' || replace(call_skills_required, '; ', ';') || ';' like '%;client;%'
    group by 1
),
cos_calls as (
    select
        to_varchar(hoop_date, 'YYYY-MM-DD') as call_date,
        count(*) as cos_inbound_calls,
        count_if(call_status = 'abandoned') as cos_abandoned_calls
    from prod_wonders_lake.call_center.calls
    where hoop_date between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
      and call_type = 'inbound_call'
      and call_skills_required is not null
      and is_within_hoop
      and (
        ';' || replace(call_skills_required, '; ', ';') || ';' like '%;chinese;%'
        or ';' || replace(call_skills_required, '; ', ';') || ';' like '%;client;%'
        or ';' || replace(call_skills_required, '; ', ';') || ';' like '%;chinese_assistant;%'
      )
    group by 1
),
orders as (
    select to_varchar(date(created_at_est), 'YYYY-MM-DD') as call_date, count(*) as total_orders
    from prod_wonders_lake.core.orders
    where created_at_est between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
      and order_status = 'submitted'
    group by 1
)
select coalesce(ca.call_date, cc.call_date, o.call_date) as call_date,
       coalesce(ca.inbound_client_calls, 0) as inbound_client_calls,
       coalesce(cc.cos_inbound_calls, 0) as cos_inbound_calls,
       coalesce(cc.cos_abandoned_calls, 0) as cos_abandoned_calls,
       coalesce(o.total_orders, 0) as total_orders
from calls ca
full outer join cos_calls cc on ca.call_date = cc.call_date
full outer join orders o on coalesce(ca.call_date, cc.call_date) = o.call_date
`;

async function fetchCallsAndOrdersByDay(
  startDate: string,
  endDate: string
): Promise<
  Map<string, { inboundClientCalls: number; cosInboundCalls: number; cosAbandonedCalls: number; totalOrders: number }>
> {
  const { columns, rows } = await runQuery(CALLS_AND_ORDERS_SQL, {
    "1": { type: "TEXT", value: startDate },
    "2": { type: "TEXT", value: endDate },
    "3": { type: "TEXT", value: startDate },
    "4": { type: "TEXT", value: endDate },
    "5": { type: "TEXT", value: startDate },
    "6": { type: "TEXT", value: endDate },
  }, 60);

  const idx = (name: string) => columns.findIndex((c) => c.toLowerCase() === name);
  const iDate = idx("call_date");
  const iCalls = idx("inbound_client_calls");
  const iCosCalls = idx("cos_inbound_calls");
  const iCosAbandoned = idx("cos_abandoned_calls");
  const iOrders = idx("total_orders");

  const result = new Map<
    string,
    { inboundClientCalls: number; cosInboundCalls: number; cosAbandonedCalls: number; totalOrders: number }
  >();
  for (const row of rows) {
    result.set(row[iDate], {
      inboundClientCalls: Number(row[iCalls]),
      cosInboundCalls: Number(row[iCosCalls]),
      cosAbandonedCalls: Number(row[iCosAbandoned]),
      totalOrders: Number(row[iOrders]),
    });
  }
  return result;
}

const ALL_CHAT_REQUEST_TYPE_KEYS = CHAT_REQUEST_TYPES.map((t) => t.key);

export async function fetchChatTrends(
  startDate: string,
  endDate: string,
  requestTypes?: ChatRequestTypeKey[]
): Promise<ChatTrendRow[]> {
  const selectedTypes = new Set(
    requestTypes && requestTypes.length > 0 ? requestTypes : ALL_CHAT_REQUEST_TYPE_KEYS
  );

  const [conversations, callsAndOrders] = await Promise.all([
    getChatConversations(),
    fetchCallsAndOrdersByDay(startDate, endDate),
  ]);

  const chatAggByDate = new Map<string, { chatCount: number; replySum: number; replyCount: number; closeSum: number; closeCount: number; replied1MinCount: number; replied1to5MinCount: number }>();
  for (const c of conversations) {
    if (c.callDate < startDate || c.callDate > endDate) continue;
    if (!selectedTypes.has(c.requestType)) continue;
    const agg = chatAggByDate.get(c.callDate) ?? { chatCount: 0, replySum: 0, replyCount: 0, closeSum: 0, closeCount: 0, replied1MinCount: 0, replied1to5MinCount: 0 };
    agg.chatCount += 1;
    if (c.replySeconds != null) {
      agg.replySum += c.replySeconds;
      agg.replyCount += 1;
      if (c.replySeconds <= 60) agg.replied1MinCount += 1;
      else if (c.replySeconds <= 300) agg.replied1to5MinCount += 1;
    }
    if (c.closeMinutes != null) {
      agg.closeSum += c.closeMinutes;
      agg.closeCount += 1;
    }
    chatAggByDate.set(c.callDate, agg);
  }

  const allDates = new Set([...chatAggByDate.keys(), ...callsAndOrders.keys()]);

  return Array.from(allDates)
    .sort()
    .map((callDate) => {
      const chatAgg = chatAggByDate.get(callDate);
      const co = callsAndOrders.get(callDate);
      return {
        callDate,
        chatCount: chatAgg?.chatCount ?? 0,
        avgReplySeconds: chatAgg && chatAgg.replyCount > 0 ? chatAgg.replySum / chatAgg.replyCount : null,
        avgCloseMinutes: chatAgg && chatAgg.closeCount > 0 ? chatAgg.closeSum / chatAgg.closeCount : null,
        replied1MinPct: chatAgg && chatAgg.replyCount > 0 ? Math.round((chatAgg.replied1MinCount / chatAgg.replyCount) * 1000) / 10 : null,
        replied1to5MinPct: chatAgg && chatAgg.replyCount > 0 ? Math.round((chatAgg.replied1to5MinCount / chatAgg.replyCount) * 1000) / 10 : null,
        repliedOver5MinPct: chatAgg && chatAgg.replyCount > 0 ? Math.round(((chatAgg.replyCount - chatAgg.replied1MinCount - chatAgg.replied1to5MinCount) / chatAgg.replyCount) * 1000) / 10 : null,
        inboundClientCalls: co?.inboundClientCalls ?? 0,
        cosInboundCalls: co?.cosInboundCalls ?? 0,
        cosAbandonedCalls: co?.cosAbandonedCalls ?? 0,
        totalOrders: co?.totalOrders ?? 0,
      };
    });
}

export type FirstTimeChatRow = {
  callDate: string;
  firstTimeUsers: number;
  cumulativeUsers: number;
};

// Fetches all inbound chat conversations with their account ID and date.
// We pull the full history (no date filter in SQL) so we can correctly
// identify first-ever conversations regardless of the selected date window.
const FIRST_TIME_CHAT_SQL = `
select
    to_varchar(date(f.ticket_created_at_est), 'YYYY-MM-DD') as call_date,
    t.restaurant_location_wid
from prod_wonders_lake.intermediate.int_core__wira_first_response_time f
join prod_wonders_lake.core.wira_tasks t on t.task_id = f.task_wid
where f.conversation_direction = 'inbound'
  and t.restaurant_location_wid is not null
`;

const FIRST_TIME_CHAT_CACHE_TTL_MS = 10 * 60 * 1000;
let firstTimeChatCache: { data: { callDate: string; accountId: string }[]; fetchedAt: number } | null = null;
let firstTimeChatInFlight: Promise<{ callDate: string; accountId: string }[]> | null = null;

async function getFirstTimeChatConversations(): Promise<{ callDate: string; accountId: string }[]> {
  const now = Date.now();
  if (firstTimeChatCache && now - firstTimeChatCache.fetchedAt < FIRST_TIME_CHAT_CACHE_TTL_MS) {
    return firstTimeChatCache.data;
  }
  if (firstTimeChatInFlight) return firstTimeChatInFlight;

  firstTimeChatInFlight = (async () => {
    const { columns, rows } = await runQuery(FIRST_TIME_CHAT_SQL, undefined, 120);
    const idx = (name: string) => columns.findIndex((c) => c.toLowerCase() === name);
    const iDate = idx("call_date");
    const iAccount = idx("restaurant_location_wid");
    const data = rows.map((row) => ({ callDate: row[iDate], accountId: String(row[iAccount]) }));
    firstTimeChatCache = { data, fetchedAt: Date.now() };
    return data;
  })();

  try {
    return await firstTimeChatInFlight;
  } finally {
    firstTimeChatInFlight = null;
  }
}

export async function fetchFirstTimeChatUsers(startDate: string, endDate: string): Promise<FirstTimeChatRow[]> {
  const rows = await getFirstTimeChatConversations();

  // Find the earliest conversation date per account across all history.
  const firstDateByAccount = new Map<string, string>();
  for (const r of rows) {
    const existing = firstDateByAccount.get(r.accountId);
    if (!existing || r.callDate < existing) firstDateByAccount.set(r.accountId, r.callDate);
  }

  // Count new accounts per day (within window) and cumulative up to each day (all history).
  const newByDate = new Map<string, number>();
  let cumulativeBeforeWindow = 0;
  for (const [, firstDate] of firstDateByAccount) {
    if (firstDate < startDate) {
      cumulativeBeforeWindow += 1;
    } else if (firstDate <= endDate) {
      newByDate.set(firstDate, (newByDate.get(firstDate) ?? 0) + 1);
    }
  }

  // Fill all dates in the window (including zero-count days) for a continuous chart.
  const result: FirstTimeChatRow[] = [];
  let cumulative = cumulativeBeforeWindow;
  for (let d = new Date(startDate + "T00:00:00"); ; d.setDate(d.getDate() + 1)) {
    const iso = d.toISOString().slice(0, 10);
    const newToday = newByDate.get(iso) ?? 0;
    cumulative += newToday;
    result.push({ callDate: iso, firstTimeUsers: newToday, cumulativeUsers: cumulative });
    if (iso >= endDate) break;
  }
  return result;
}

export type ChannelMixRow = {
  weekStart: string; // YYYY-MM-DD of the Monday
  callOnly: number;
  chatOnly: number;
  both: number;
};

// Two fast queries combined in JS to avoid an expensive restaurants join.
// Chat side: wira_tasks has restaurant_unique_code directly.
// Call side: daily_restaurant_call_metrics has restaurant_id (UUID); we map
//   UUID→unique_code via a restaurants lookup on the small result set only.
// Fetches (date, unique_code) for all inbound chats in the window.
const CHANNEL_MIX_CHAT_BY_DAY_SQL = `
select to_varchar(date(t.task_created_at_est), 'YYYY-MM-DD') as call_date, t.restaurant_unique_code
from prod_wonders_lake.core.wira_tasks t
join prod_wonders_lake.intermediate.int_core__wira_first_response_time f on f.task_wid = t.task_id
where f.conversation_direction = 'inbound'
  and t.restaurant_unique_code is not null
  and date(t.task_created_at_est) between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
`;

// Fetches (date, restaurant_id) for all restaurants that called in the window.
const CHANNEL_MIX_CALL_BY_DAY_SQL = `
select to_varchar(call_date, 'YYYY-MM-DD') as call_date, restaurant_id
from prod_wonders_lake.call_center.daily_restaurant_call_metrics
where call_date between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
  and restaurant_id is not null
`;

// Returns Monday-aligned ISO week start dates covering [startDate, endDate].
function weekStarts(startDate: string, endDate: string): string[] {
  const start = new Date(startDate + "T00:00:00");
  const end = new Date(endDate + "T00:00:00");
  const monday = new Date(start);
  monday.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const weeks: string[] = [];
  for (let d = new Date(monday); d <= end; d.setDate(d.getDate() + 7)) {
    weeks.push(d.toISOString().slice(0, 10));
  }
  return weeks;
}

function isoWeekStart(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export async function fetchChannelMix(startDate: string, endDate: string): Promise<ChannelMixRow[]> {
  // 3 queries total regardless of number of weeks.
  const [chatByDay, callByDay] = await Promise.all([
    runQuery(CHANNEL_MIX_CHAT_BY_DAY_SQL, {
      "1": { type: "TEXT", value: startDate },
      "2": { type: "TEXT", value: endDate },
    }, 120),
    runQuery(CHANNEL_MIX_CALL_BY_DAY_SQL, {
      "1": { type: "TEXT", value: startDate },
      "2": { type: "TEXT", value: endDate },
    }, 120),
  ]);

  // Collect all unique chat codes to map → UUIDs.
  const allChatCodes = new Set(chatByDay.rows.map((r) => r[1] as string));
  let codeToId = new Map<string, string>();
  if (allChatCodes.size > 0) {
    const codeList = Array.from(allChatCodes).map((c) => `'${c.replace(/'/g, "''")}'`).join(",");
    const mapResult = await runQuery(
      `select unique_code, id from prod_wonders_lake.core.restaurants where unique_code in (${codeList})`,
      undefined, 120
    );
    for (const [code, id] of mapResult.rows) codeToId.set(code as string, id as string);
  }

  // Group by week in JS.
  // chatByWeek: weekStart → Set of restaurant UUIDs
  const chatByWeek = new Map<string, Set<string>>();
  for (const [date, code] of chatByDay.rows) {
    const ws = isoWeekStart(date as string);
    const id = codeToId.get(code as string);
    if (!id) continue;
    if (!chatByWeek.has(ws)) chatByWeek.set(ws, new Set());
    chatByWeek.get(ws)!.add(id);
  }
  // callByWeek: weekStart → Set of restaurant UUIDs
  const callByWeek = new Map<string, Set<string>>();
  for (const [date, id] of callByDay.rows) {
    const ws = isoWeekStart(date as string);
    if (!callByWeek.has(ws)) callByWeek.set(ws, new Set());
    callByWeek.get(ws)!.add(id as string);
  }

  return weekStarts(startDate, endDate).map((ws) => {
    const chatIds = chatByWeek.get(ws) ?? new Set<string>();
    const callIds = callByWeek.get(ws) ?? new Set<string>();
    let both = 0;
    for (const id of chatIds) if (callIds.has(id)) both++;
    return { weekStart: ws, callOnly: callIds.size - both, chatOnly: chatIds.size - both, both };
  });
}

export async function fetchDailyTrends(startDate: string, endDate: string): Promise<DailyTrendRow[]> {
  const skillSelects = (Object.keys(SKILLS) as SkillKey[])
    .map((key) => SKILL_SELECT_TEMPLATE(key))
    .join("\nunion all\n");
  const sql = SQL_TEMPLATE.replace("{skillSelects}", skillSelects);

  const { columns, rows } = await runQuery(sql, {
    "1": { type: "TEXT", value: startDate },
    "2": { type: "TEXT", value: endDate },
  });

  const idx = (name: string) => columns.findIndex((c) => c.toLowerCase() === name);
  const iDate = idx("call_date");
  const iSkill = idx("skill");
  const iTotal = idx("total_calls");
  const iAbandoned = idx("abandoned_calls");
  const iSla = idx("calls_within_sla");
  const iAht = idx("avg_handle_time_seconds");

  return rows.map((row) => {
    const totalCalls = Number(row[iTotal]);
    const abandonedCalls = Number(row[iAbandoned]);
    const callsWithinSla = Number(row[iSla]);
    const skill = row[iSkill] as SkillKey;
    return {
      callDate: row[iDate],
      skill,
      skillLabel: SKILLS[skill],
      totalCalls,
      abandonedCalls,
      callsWithinSla,
      avgHandleTimeSeconds: row[iAht] != null ? Number(row[iAht]) : null,
      abandonmentRatePct: totalCalls > 0 ? Math.round((abandonedCalls / totalCalls) * 10000) / 100 : 0,
      slaPct: totalCalls > 0 ? Math.round((callsWithinSla / totalCalls) * 10000) / 100 : 0,
    };
  });
}

export type WeeklyCallTrendRow = {
  weekStart: string; // YYYY-MM-DD Monday
  client: number;
  chinese_assistant: number;
  totalCalls: number;
  totalOrders: number;
  callsPerOrderPct: number | null;
};

const WEEKLY_CALL_TREND_SQL = `
with base as (
    select
        dateadd('day', -(dayofweekiso(hoop_date) - 1), hoop_date) as week_start,
        ';' || replace(call_skills_required, '; ', ';') || ';' as skills_norm
    from prod_wonders_lake.call_center.calls
    where hoop_date between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
      and call_skills_required is not null
      and is_within_hoop
      and call_type = 'inbound_call'
),
calls_by_week as (
    select
        to_varchar(week_start, 'YYYY-MM-DD') as week_start,
        count_if(skills_norm like '%;chinese;%')           as chinese,
        count_if(skills_norm like '%;client;%')            as client,
        count_if(skills_norm like '%;chinese_assistant;%') as chinese_assistant
    from base
    group by week_start
),
orders_by_week as (
    select
        to_varchar(dateadd('day', -(dayofweekiso(date(created_at_est)) - 1), date(created_at_est)), 'YYYY-MM-DD') as week_start,
        count(*) as total_orders
    from prod_wonders_lake.core.orders
    where created_at_est between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
      and order_status = 'submitted'
    group by week_start
)
select
    coalesce(c.week_start, o.week_start) as week_start,
    coalesce(c.chinese, 0)           as chinese,
    coalesce(c.client, 0)            as client,
    coalesce(c.chinese_assistant, 0) as chinese_assistant,
    coalesce(o.total_orders, 0)      as total_orders
from calls_by_week c
full outer join orders_by_week o on c.week_start = o.week_start
order by week_start
`;

export async function fetchWeeklyCallTrends(startDate: string, endDate: string): Promise<WeeklyCallTrendRow[]> {
  const { columns, rows } = await runQuery(WEEKLY_CALL_TREND_SQL, {
    "1": { type: "TEXT", value: startDate },
    "2": { type: "TEXT", value: endDate },
    "3": { type: "TEXT", value: startDate },
    "4": { type: "TEXT", value: endDate },
  }, 60);

  const idx = (name: string) => columns.findIndex((c) => c.toLowerCase() === name);
  const iWeek = idx("week_start");
  const iChinese = idx("chinese");
  const iClient = idx("client");
  const iCa = idx("chinese_assistant");
  const iOrders = idx("total_orders");

  return rows.map((row) => {
    const client = Number(row[iClient]);
    const chinese_assistant = Number(row[iCa]);
    const totalCalls = client + chinese_assistant;
    const totalOrders = Number(row[iOrders]);
    return {
      weekStart: row[iWeek] as string,
      client,
      chinese_assistant,
      totalCalls,
      totalOrders,
      callsPerOrderPct: totalOrders > 0 ? Math.round((totalCalls / totalOrders) * 1000) / 10 : null,
    };
  });
}

export type WeeklyCallHoursRow = {
  weekStart: string;
  clientHours: number;
  chineseAssistantHours: number;
  totalHours: number;
  clientCalls: number;
  chineseAssistantCalls: number;
  clientTalkSec: number;
  chineseAssistantTalkSec: number;
};

const WEEKLY_CALL_HOURS_SQL = `
with base as (
    select
        dateadd('day', -(dayofweekiso(hoop_date) - 1), hoop_date) as week_start,
        ';' || replace(call_skills_required, '; ', ';') || ';' as skills_norm,
        coalesce(call_duration_in_seconds, 0) + coalesce(wrap_up_time_in_seconds, 0) as handle_seconds,
        coalesce(call_duration_in_seconds, 0)                                          as talk_seconds
    from prod_wonders_lake.call_center.calls
    where hoop_date between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
      and call_skills_required is not null
      and is_within_hoop
      and call_type = 'inbound_call'
),
hours_by_week as (
    select
        to_varchar(week_start, 'YYYY-MM-DD') as week_start,
        sum(case when skills_norm like '%;client;%'            then handle_seconds else 0 end) / 3600.0 as client_hours,
        sum(case when skills_norm like '%;chinese_assistant;%' then handle_seconds else 0 end) / 3600.0 as chinese_assistant_hours,
        sum(case when skills_norm like '%;client;%'            then talk_seconds else 0 end) as client_talk_sec,
        sum(case when skills_norm like '%;chinese_assistant;%' then talk_seconds else 0 end) as chinese_assistant_talk_sec,
        count_if(skills_norm like '%;client;%')            as client_calls,
        count_if(skills_norm like '%;chinese_assistant;%') as chinese_assistant_calls
    from base
    group by week_start
)
select
    week_start,
    client_hours,
    chinese_assistant_hours,
    client_talk_sec,
    chinese_assistant_talk_sec,
    client_calls,
    chinese_assistant_calls
from hours_by_week
order by week_start
`;

export async function fetchWeeklyCallHours(startDate: string, endDate: string): Promise<WeeklyCallHoursRow[]> {
  const { columns, rows } = await runQuery(WEEKLY_CALL_HOURS_SQL, {
    "1": { type: "TEXT", value: startDate },
    "2": { type: "TEXT", value: endDate },
  }, 60);

  const idx = (name: string) => columns.findIndex((c) => c.toLowerCase() === name);
  const iWeek = idx("week_start");
  const iClient = idx("client_hours");
  const iCa = idx("chinese_assistant_hours");
  const iClientTalk = idx("client_talk_sec");
  const iCaTalk = idx("chinese_assistant_talk_sec");
  const iClientCalls = idx("client_calls");
  const iCaCalls = idx("chinese_assistant_calls");

  return rows.map((row) => {
    const clientHours = Math.round(Number(row[iClient]) * 10) / 10;
    const chineseAssistantHours = Math.round(Number(row[iCa]) * 10) / 10;
    const totalHours = Math.round((clientHours + chineseAssistantHours) * 10) / 10;
    return {
      weekStart: row[iWeek] as string,
      clientHours,
      chineseAssistantHours,
      totalHours,
      clientCalls: Number(row[iClientCalls]),
      chineseAssistantCalls: Number(row[iCaCalls]),
      clientTalkSec: Number(row[iClientTalk]),
      chineseAssistantTalkSec: Number(row[iCaTalk]),
    };
  });
}

// CA issue category breakdown — week-by-week counts per issue_category
// joined from audit_score_call_metrics (audited CA calls only)
export type CAIssueRow = {
  weekStart: string;
  [issueCategory: string]: string | number;
};

const CA_ISSUE_SQL = `
with ca_calls as (
    select
        dateadd('day', -(dayofweekiso(date(created_at_est)) - 1), date(created_at_est)) as week_start,
        issue_code as issue_category
    from prod_wonders_lake.data_science.ca_call_categorization
    where date(created_at_est) between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
      and issue_code is not null
      and issue_code not ilike 'unknown%'
)
select
    to_varchar(week_start, 'YYYY-MM-DD') as week_start,
    issue_category,
    count(*) as call_count
from ca_calls
group by week_start, issue_category
order by week_start, issue_category
`;

export async function fetchCAIssueTrends(startDate: string, endDate: string): Promise<{ weeks: string[]; categories: string[]; otherCodes: string[]; rows: CAIssueRow[] }> {
  const { columns, rows } = await runQuery(CA_ISSUE_SQL, {
    "1": { type: "TEXT", value: startDate },
    "2": { type: "TEXT", value: endDate },
  }, 60);

  const iWeek = columns.findIndex((c) => c.toLowerCase() === "week_start");
  const iCat = columns.findIndex((c) => c.toLowerCase() === "issue_category");
  const iCount = columns.findIndex((c) => c.toLowerCase() === "call_count");

  const TOP_N = 9;

  // Accumulate raw counts
  const weekMap = new Map<string, Record<string, number>>();
  const totalByCategory: Record<string, number> = {};

  for (const row of rows) {
    const week = row[iWeek] as string;
    const cat = row[iCat] as string;
    const count = Number(row[iCount]);
    totalByCategory[cat] = (totalByCategory[cat] ?? 0) + count;
    if (!weekMap.has(week)) weekMap.set(week, {});
    weekMap.get(week)![cat] = count;
  }

  // Top N categories by total volume; everything else → "other"
  const top = Object.entries(totalByCategory)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_N)
    .map(([cat]) => cat);
  const topSet = new Set(top);
  const categories = [...top, "other"];

  const weeks = Array.from(weekMap.keys()).sort();
  const pivoted: CAIssueRow[] = weeks.map((w) => {
    const wData = weekMap.get(w)!;
    const entry: CAIssueRow = { weekStart: w };
    let otherCount = 0;
    for (const [cat, count] of Object.entries(wData)) {
      if (topSet.has(cat)) entry[cat] = count;
      else otherCount += count;
    }
    for (const cat of top) if (entry[cat] === undefined) entry[cat] = 0;
    entry["other"] = otherCount;
    return entry;
  });

  const otherCodes = Object.keys(totalByCategory).filter((c) => !topSet.has(c));
  return { weeks, categories, otherCodes, rows: pivoted };
}

// CA call stats by issue_code — for filtering the volume & hours charts
export type CAIssueCallStatRow = {
  weekStart: string;
  issueCode: string;
  callCount: number;
  handleHours: number;
  talkSec: number;
};

const CA_ISSUE_CALL_STATS_SQL = `
select
    to_varchar(dateadd('day', -(dayofweekiso(c.hoop_date) - 1), c.hoop_date), 'YYYY-MM-DD') as week_start,
    cat.issue_code,
    count(*) as call_count,
    sum(coalesce(c.call_duration_in_seconds, 0) + coalesce(c.wrap_up_time_in_seconds, 0)) / 3600.0 as handle_hours,
    sum(coalesce(c.call_duration_in_seconds, 0)) as talk_sec_total
from prod_wonders_lake.call_center.calls c
inner join prod_wonders_lake.data_science.ca_call_categorization cat
    on c.conversation_id = cat.conversation_id
where c.hoop_date between to_date(?, 'YYYY-MM-DD') and to_date(?, 'YYYY-MM-DD')
  and c.call_skills_required ilike '%chinese_assistant%'
  and c.is_within_hoop
  and c.call_type = 'inbound_call'
  and cat.issue_code not ilike 'unknown%'
group by week_start, cat.issue_code
order by week_start, cat.issue_code
`;

export async function fetchCAIssueCallStats(startDate: string, endDate: string): Promise<CAIssueCallStatRow[]> {
  const { columns, rows } = await runQuery(CA_ISSUE_CALL_STATS_SQL, {
    "1": { type: "TEXT", value: startDate },
    "2": { type: "TEXT", value: endDate },
  }, 60);

  const idx = (n: string) => columns.findIndex((c) => c.toLowerCase() === n);
  const iWeek = idx("week_start");
  const iCode = idx("issue_code");
  const iCount = idx("call_count");
  const iHours = idx("handle_hours");
  const iTalk = idx("talk_sec_total");

  return rows.map((r) => ({
    weekStart: r[iWeek] as string,
    issueCode: r[iCode] as string,
    callCount: Number(r[iCount]),
    handleHours: Math.round(Number(r[iHours]) * 10) / 10,
    talkSec: Number(r[iTalk]),
  }));
}
