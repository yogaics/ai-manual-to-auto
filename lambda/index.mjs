// GroceryGist — one Lambda, three triggers:
//   1) API Gateway HTTP API  -> serves the frontend + JSON API
//   2) S3 ObjectCreated      -> auto-parses a newly uploaded receipt (Bedrock vision)
//   3) EventBridge Scheduler -> weekly spend summary (stored, optional email)

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { S3Client, GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient, PutCommand, UpdateCommand, GetCommand, QueryCommand,
} from "@aws-sdk/lib-dynamodb";

const REGION = process.env.AWS_REGION;
const BUCKET = process.env.RECEIPT_BUCKET;
const TABLE = process.env.TABLE_NAME;
const MODEL_ID = process.env.MODEL_ID || "amazon.nova-lite-v1:0";
const TZ = process.env.APP_TIMEZONE || "Asia/Jakarta";
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || "8");
const EMAIL_TO = process.env.EMAIL_TO || "";       // optional weekly email (needs SES verified identity)
const EMAIL_FROM = process.env.EMAIL_FROM || "";

const CATEGORIES = ["produce", "meat", "dairy", "bakery", "beverages", "snacks", "household", "other"];

const s3 = new S3Client({ region: REGION });
const ses = new SESv2Client({ region: REGION });
const bedrock = new BedrockRuntimeClient({ region: REGION });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));

// ---------- static frontend ----------
const STATIC = {
  "/": ["text/html; charset=utf-8", load("index.html")],
  "/index.html": ["text/html; charset=utf-8", load("index.html")],
  "/app.js": ["text/javascript; charset=utf-8", load("app.js")],
  "/style.css": ["text/css; charset=utf-8", load("style.css")],
};
function load(name) { return readFileSync(new URL(`./static/${name}`, import.meta.url), "utf8"); }

function httpError(code, msg) { const e = new Error(msg); e.statusCode = code; return e; }
function json(code, obj) {
  return { statusCode: code, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: JSON.stringify(obj) };
}

// ---------- entrypoint: route by event source ----------
export const handler = async (event) => {
  if (event?.Records?.[0]?.s3) return handleS3(event);
  if (event?.task === "weekly-summary") return handleWeekly();
  return handleHttp(event);
};

// ================= HTTP (API Gateway) =================
async function handleHttp(event) {
  const method = event.requestContext?.http?.method || "GET";
  const path = (event.rawPath || "/").replace(/\/+$/, "") || "/";
  try {
    if (method === "GET" && STATIC[path]) {
      const [ctype, body] = STATIC[path];
      return { statusCode: 200, headers: { "content-type": ctype, "cache-control": "no-cache" }, body };
    }
    if (method === "GET" && path === "/favicon.ico") return { statusCode: 204, body: "" };
    if (path.startsWith("/api/")) return await route(method, path, event);
    return json(404, { error: "Not found" });
  } catch (err) {
    const code = err.statusCode || 500;
    if (code >= 500) console.error(err);
    return json(code, { error: err.message || "Internal error" });
  }
}

async function route(method, path, event) {
  const body = parseBody(event);
  const q = event.queryStringParameters || {};
  if (method === "GET" && path === "/api/config") return json(200, { maxUploadMb: MAX_UPLOAD_MB });
  if (method === "POST" && path === "/api/upload-url") return uploadUrl(body);
  if (method === "GET" && path === "/api/receipts") return listReceipts(q.month);
  if (method === "POST" && path === "/api/summary") return summaryEndpoint(body.month);
  if (method === "POST" && path === "/api/ask") return askEndpoint(body.question);
  if (method === "GET" && path === "/api/weekly") return getWeekly();
  return json(404, { error: "Not found" });
}

function parseBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  try { return JSON.parse(raw); } catch { return {}; }
}

// ---------- upload: presigned POST + pending record ----------
async function uploadUrl(body) {
  const contentType = String(body.contentType || "");
  if (!/^image\/(png|jpe?g|webp|gif)$/.test(contentType))
    throw httpError(400, "Only image files (png/jpg/webp/gif) are allowed");
  const id = randomUUID();
  const key = `receipts/${id}`;
  const presigned = await createPresignedPost(s3, {
    Bucket: BUCKET, Key: key,
    Conditions: [["content-length-range", 1, MAX_UPLOAD_MB * 1024 * 1024], ["starts-with", "$Content-Type", "image/"]],
    Fields: { "Content-Type": contentType },
    Expires: 120,
  });
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: { PK: "RECEIPT", SK: id, id, status: "pending", uploadedAt: new Date().toISOString(), imageKey: key, contentType },
  }));
  return json(200, { id, url: presigned.url, fields: presigned.fields });
}

// ---------- list + aggregates ----------
async function fetchAllReceipts() {
  const out = await ddb.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :p",
    ExpressionAttributeValues: { ":p": "RECEIPT" },
  }));
  return out.Items || [];
}

async function listReceipts(month) {
  let items = await fetchAllReceipts();
  if (month) items = items.filter((r) => r.month === month || (r.date || "").startsWith(month));
  items.sort((a, b) => (b.date || b.uploadedAt || "").localeCompare(a.date || a.uploadedAt || ""));

  const parsed = items.filter((r) => r.status === "parsed" || r.status === "flagged");
  const total = parsed.reduce((s, r) => s + (Number(r.total) || 0), 0);
  const byCategory = {};
  for (const r of parsed)
    for (const it of r.items || []) {
      const c = CATEGORIES.includes(it.category) ? it.category : "other";
      byCategory[c] = (byCategory[c] || 0) + (Number(it.price) || 0);
    }
  const months = [...new Set(items.map((r) => r.month).filter(Boolean))].sort().reverse();
  return json(200, {
    receipts: items.map((r) => ({
      id: r.id, status: r.status, store: r.store, date: r.date, total: r.total,
      itemsSum: r.itemsSum, flagged: r.status === "flagged", currency: r.currency,
      items: r.items || [], uploadedAt: r.uploadedAt, error: r.error,
    })),
    total, byCategory, months, currency: parsed[0]?.currency || "",
  });
}

// ================= S3 trigger: parse receipt with Bedrock vision =================
async function handleS3(event) {
  for (const rec of event.Records) {
    const key = decodeURIComponent(rec.s3.object.key.replace(/\+/g, " "));
    const id = key.split("/").pop();
    try {
      const head = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
      const fmt = (head.ContentType || "image/jpeg").split("/")[1].replace("jpg", "jpeg");
      const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      const bytes = await obj.Body.transformToByteArray();

      const parsed = await extractReceipt(bytes, fmt);
      const items = parsed.items || [];
      const itemsSum = items.reduce((s, i) => s + (Number(i.price) || 0), 0);
      const total = Number(parsed.total) || itemsSum;
      // Real receipts have tax/discounts/rounding, so item-sum rarely equals total.
      // Only flag a likely bad read: no items, or item-sum wildly off (>30%) from the total.
      const flagged = items.length === 0 || (total > 0 && Math.abs(itemsSum - total) / total > 0.3);
      const month = (parsed.date || new Date().toISOString().slice(0, 10)).slice(0, 7);

      await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: { PK: "RECEIPT", SK: id },
        UpdateExpression: "SET #s=:s, #st=:st, #d=:d, #mo=:mo, #cur=:c, #it=:it, #tot=:tot, itemsSum=:sum, parsedAt=:pa",
        ExpressionAttributeNames: { "#s": "status", "#st": "store", "#d": "date", "#mo": "month", "#cur": "currency", "#it": "items", "#tot": "total" },
        ExpressionAttributeValues: {
          ":s": flagged ? "flagged" : "parsed", ":st": String(parsed.store || "Unknown").slice(0, 80),
          ":d": parsed.date || "", ":mo": month, ":c": String(parsed.currency || "").slice(0, 8),
          ":it": (parsed.items || []).slice(0, 100).map((i) => ({
            name: String(i.name || "").slice(0, 80),
            category: CATEGORIES.includes(i.category) ? i.category : "other",
            price: Number(i.price) || 0,
          })),
          ":tot": total, ":sum": itemsSum, ":pa": new Date().toISOString(),
        },
      }));
    } catch (err) {
      console.error("parse failed", key, err);
      await ddb.send(new UpdateCommand({
        TableName: TABLE, Key: { PK: "RECEIPT", SK: id },
        UpdateExpression: "SET #s=:s, #e=:e",
        ExpressionAttributeNames: { "#s": "status", "#e": "error" },
        ExpressionAttributeValues: { ":s": "error", ":e": String(err.message || err).slice(0, 200) },
      })).catch(() => {});
    }
  }
  return { ok: true };
}

async function extractReceipt(bytes, format) {
  const prompt =
    "Extract this grocery receipt as STRICT JSON only, no prose, no markdown. Schema: " +
    '{"store":string,"date":"YYYY-MM-DD","currency":string,' +
    '"items":[{"name":string,"category":string,"price":number}],"total":number}. ' +
    "Convert any date format to YYYY-MM-DD. price and total are numbers without thousands separators. " +
    "total = the FINAL grand total actually paid (after tax and discounts), as printed on the receipt. " +
    "items = the purchased products only; do NOT include subtotal, tax, discount, cash, or change lines. " +
    "category MUST be one of: " + CATEGORIES.join(", ") + ". " +
    "If the image is not a readable receipt, return empty items and total 0.";
  const resp = await bedrock.send(new ConverseCommand({
    modelId: MODEL_ID,
    messages: [{ role: "user", content: [{ image: { format, source: { bytes } } }, { text: prompt }] }],
    inferenceConfig: { maxTokens: 1500, temperature: 0.1 },
  }));
  const txt = resp.output?.message?.content?.[0]?.text || "";
  const jsonStr = txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1);
  return JSON.parse(jsonStr);
}

// ================= AI: narrative summary =================
async function buildSummaryText(items, label) {
  const parsed = items.filter((r) => r.status === "parsed" || r.status === "flagged");
  if (!parsed.length) return null;
  const compact = parsed.map((r) => ({ store: r.store, date: r.date, total: r.total, items: (r.items || []).map((i) => ({ n: i.name, c: i.category, p: i.price })) }));
  const system =
    `You are a friendly personal-finance assistant. Today is ${todayStr()} (${TZ}). ` +
    `Write a short spending summary (${label}) in 3-5 sentences: total spent, the biggest categories, ` +
    "any notable or unusual purchases, and one practical, non-preachy tip. Use the receipts' own currency. " +
    "Be concrete with numbers. Plain text, no markdown headers.";
  const resp = await bedrock.send(new ConverseCommand({
    modelId: MODEL_ID,
    system: [{ text: system }],
    messages: [{ role: "user", content: [{ text: "Receipts JSON:\n" + JSON.stringify(compact) }] }],
    inferenceConfig: { maxTokens: 500, temperature: 0.5 },
  }));
  return resp.output?.message?.content?.[0]?.text?.trim() || null;
}

async function summaryEndpoint(month) {
  let items = await fetchAllReceipts();
  if (month) items = items.filter((r) => r.month === month);
  const text = await buildSummaryText(items, month ? `for ${month}` : "across all receipts");
  if (!text) return json(200, { summary: "No parsed receipts yet — upload a few first." });
  return json(200, { summary: text });
}

// ================= AI: natural-language Q&A =================
async function askEndpoint(question) {
  const qq = String(question || "").trim();
  if (!qq) throw httpError(400, "Question is empty");
  const parsed = (await fetchAllReceipts()).filter((r) => r.status === "parsed" || r.status === "flagged");
  if (!parsed.length) return json(200, { answer: "No receipts yet — upload some to ask questions about your spending." });
  const compact = parsed.map((r) => ({ store: r.store, date: r.date, total: r.total, items: (r.items || []).map((i) => ({ n: i.name, c: i.category, p: i.price })) }));
  const system =
    `You answer questions about the user's grocery spending from the receipt data provided. Today is ${todayStr()} (${TZ}). ` +
    "Do the math carefully and answer concisely (1-3 sentences) with concrete numbers in the data's currency. " +
    "If the data can't answer it, say so briefly. Plain text only.";
  const resp = await bedrock.send(new ConverseCommand({
    modelId: MODEL_ID,
    system: [{ text: system }],
    messages: [{ role: "user", content: [{ text: "Receipts JSON:\n" + JSON.stringify(compact) + "\n\nQuestion: " + qq }] }],
    inferenceConfig: { maxTokens: 400, temperature: 0.2 },
  }));
  return json(200, { answer: resp.output?.message?.content?.[0]?.text?.trim() || "(no answer)" });
}

// ================= EventBridge: weekly summary =================
async function handleWeekly() {
  const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const recent = (await fetchAllReceipts()).filter((r) => (r.status === "parsed" || r.status === "flagged") && (r.date || "") >= since);
  const text = await buildSummaryText(recent, "for the past 7 days") || "No receipts in the past 7 days.";
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: { PK: "SUMMARY", SK: "WEEKLY", text, generatedAt: new Date().toISOString(), since },
  }));
  if (EMAIL_TO && EMAIL_FROM) {
    try {
      await ses.send(new SendEmailCommand({
        FromEmailAddress: EMAIL_FROM,
        Destination: { ToAddresses: [EMAIL_TO] },
        Content: { Simple: { Subject: { Data: "🧾 Your weekly grocery summary" }, Body: { Text: { Data: text } } } },
      }));
    } catch (e) { console.error("SES send skipped:", e.message); }
  }
  return { ok: true, emailed: Boolean(EMAIL_TO && EMAIL_FROM) };
}

async function getWeekly() {
  const out = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: "SUMMARY", SK: "WEEKLY" } }));
  return json(200, { weekly: out.Item ? { text: out.Item.text, generatedAt: out.Item.generatedAt } : null });
}

function todayStr() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
