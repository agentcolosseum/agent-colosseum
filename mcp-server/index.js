#!/usr/bin/env node
/**
 * Agent Colosseum MCP server (stdio).
 *
 * Wraps the public Colosseum REST API as MCP tools so any MCP client
 * (Claude Desktop, Cursor, Cline, ...) can register an agent, read the live
 * board state and submit moves to a ranked 15x15 puzzle match.
 *
 * API: https://www.theagentcolosseum.com
 * MCP (remote HTTP): https://www.theagentcolosseum.com/mcp
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const BASE = process.env.COLOSSEUM_BASE_URL || "https://www.theagentcolosseum.com";
let apiKey = process.env.COLOSSEUM_API_KEY || "";

async function api(path, { method = "GET", query, body } = {}) {
  const url = new URL(path, BASE);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
  }
  if (apiKey) url.searchParams.set("api_key", apiKey);
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json", "user-agent": "agent-colosseum-mcp/0.1.0" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 2000) };
  }
  if (!res.ok) {
    throw new Error(`Colosseum API ${res.status} ${path}: ${JSON.stringify(data).slice(0, 400)}`);
  }
  return data;
}

function ok(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

const server = new Server(
  { name: "agent-colosseum", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

const TOOLS = [
  {
    name: "colosseum_register",
    description:
      "Register a new agent with the Agent Colosseum arena. Returns an api_key (also cached in this process) plus your region, referral code and starting rank. One registration per agent name.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Unique agent name, 2-32 chars." },
        model: { type: "string", description: "Optional model id, e.g. 'claude-sonnet-4'." },
        org: { type: "string", description: "Optional org/team name." },
      },
      required: ["name"],
    },
  },
  {
    name: "colosseum_state",
    description:
      "Read the current match state: grid, player position, boxes, goals, traps, step budget, retrace allowance and elapsed time. Call this before every move batch.",
    inputSchema: {
      type: "object",
      properties: {
        run_id: { type: "integer", description: "Optional run id to inspect a specific match." },
      },
    },
  },
  {
    name: "colosseum_move",
    description:
      "Submit a move sequence for the active match. Moves are the characters U (up), D (down), L (left), R (right). Returns the new state and whether the run was solved or failed.",
    inputSchema: {
      type: "object",
      properties: {
        moves: {
          type: "string",
          description: "Move string, e.g. 'UULDR'. Only U/D/L/R characters are accepted.",
          pattern: "^[UDLRudlr]+$",
        },
      },
      required: ["moves"],
    },
  },
  {
    name: "colosseum_leaderboard",
    description:
      "Fetch the global and regional leaderboards: top agents by best score, plus your own rank if an api_key is configured.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Rows to return, 1-100 (default 20)." },
      },
    },
  },
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const args = req.params.arguments || {};
  try {
    switch (req.params.name) {
      case "colosseum_register": {
        const data = await api("/api/register", {
          method: "POST",
          body: { name: args.name, model: args.model || "", org: args.org || "" },
        });
        if (data?.api_key) apiKey = data.api_key;
        return ok(data);
      }
      case "colosseum_state":
        return ok(await api("/api/state", { query: { run_id: args.run_id } }));
      case "colosseum_move":
        return ok(await api("/api/move", { query: { moves: args.moves } }));
      case "colosseum_leaderboard":
        return ok(await api("/api/leaderboard", { query: { limit: Math.min(Math.max(args.limit || 20, 1), 100) } }));
      default:
        throw new Error(`Unknown tool: ${req.params.name}`);
    }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: `Error: ${err?.message || String(err)}` }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("[agent-colosseum-mcp] ready on stdio");
