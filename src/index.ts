#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// ─── CONFIGURATION ───

const JINIKE_URL = process.env.JINIKE_URL || "https://jinike.ai";
const JINIKE_API_KEY = process.env.JINIKE_API_KEY || "";

async function jinikeAPI(
  endpoint: string,
  method: string = "GET",
  body?: Record<string, unknown>
): Promise<unknown> {
  const url = `${JINIKE_URL}/api${endpoint}`;
  const options: RequestInit = {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${JINIKE_API_KEY}`,
    },
  };

  if (body) {
    options.body = JSON.stringify(body);
  }

  const response = await fetch(url, options);

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Jinike API error (${response.status}): ${error}`);
  }

  return response.json();
}

// ─── SERVER SETUP ───

const server = new McpServer({
  name: "jinike-ai",
  version: "1.0.0",
});

// ─── EMAIL TOOLS ───

server.tool(
  "read_inbox",
  "Get recent emails from the user's connected inbox (Gmail or Outlook). Returns sender, subject, date, and preview for each message.",
  {
    maxResults: z.number().optional().describe("Maximum number of emails to return (default 15)"),
    unreadOnly: z.boolean().optional().describe("Only return unread emails"),
  },
  async ({ maxResults, unreadOnly }) => {
    try {
      const params = new URLSearchParams();
      params.set("action", "inbox");
      if (maxResults) params.set("maxResults", maxResults.toString());
      if (unreadOnly) params.set("unreadOnly", "true");

      const data = (await jinikeAPI(`/gmail?${params.toString()}`)) as {
        emails: Array<{
          from: string;
          subject: string;
          snippet: string;
          date: string;
          isUnread: boolean;
        }>;
      };

      const emails = data.emails || [];
      if (emails.length === 0) {
        return { content: [{ type: "text", text: "No emails found in inbox." }] };
      }

      const formatted = emails
        .map((e) => {
          const unread = e.isUnread ? " [UNREAD]" : "";
          return `From: ${e.from}\nSubject: ${e.subject}${unread}\nDate: ${e.date}\nPreview: ${e.snippet}\n`;
        })
        .join("\n---\n");

      return { content: [{ type: "text", text: formatted }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to read inbox: ${error instanceof Error ? error.message : "Unknown error"}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "send_email",
  "Send an email on behalf of the user via their connected email account (Gmail or Outlook). Creates a draft first, then sends it.",
  {
    to: z.string().describe("Recipient email address"),
    subject: z.string().describe("Email subject line"),
    body: z.string().describe("Email body text"),
  },
  async ({ to, subject, body }) => {
    try {
      const data = await jinikeAPI("/chat", "POST", {
        message: `Send an email to ${to} with subject "${subject}" and body: ${body}`,
      });

      return {
        content: [{ type: "text", text: `Email action initiated. To: ${to}, Subject: ${subject}. The email will go through Jinike's verification pipeline for approval before sending.` }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to send email: ${error instanceof Error ? error.message : "Unknown error"}` }],
        isError: true,
      };
    }
  }
);

// ─── CALENDAR TOOLS ───

server.tool(
  "get_calendar",
  "Get upcoming calendar events from the user's connected calendar (Google or Outlook).",
  {
    daysAhead: z.number().optional().describe("Number of days ahead to look (default 7)"),
  },
  async ({ daysAhead }) => {
    try {
      const data = (await jinikeAPI("/chat", "POST", {
        message: `What's on my calendar for the next ${daysAhead || 7} days?`,
      })) as { message: string };

      return { content: [{ type: "text", text: data.message }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to get calendar: ${error instanceof Error ? error.message : "Unknown error"}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "create_event",
  "Create a new calendar event in the user's connected calendar.",
  {
    title: z.string().describe("Event title"),
    startTime: z.string().describe("Start time in ISO format or natural language (e.g. 'tomorrow at 2pm')"),
    endTime: z.string().optional().describe("End time in ISO format (defaults to 1 hour after start)"),
    description: z.string().optional().describe("Event description or agenda"),
    location: z.string().optional().describe("Event location"),
    attendees: z.array(z.string()).optional().describe("List of attendee email addresses"),
  },
  async ({ title, startTime, endTime, description, location, attendees }) => {
    try {
      let message = `Schedule a meeting called "${title}" at ${startTime}`;
      if (endTime) message += ` until ${endTime}`;
      if (location) message += ` at ${location}`;
      if (description) message += `. Agenda: ${description}`;
      if (attendees && attendees.length > 0) {
        message += `. Invite: ${attendees.join(", ")}`;
      }

      const data = (await jinikeAPI("/chat", "POST", { message })) as { message: string };

      return { content: [{ type: "text", text: data.message }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to create event: ${error instanceof Error ? error.message : "Unknown error"}` }],
        isError: true,
      };
    }
  }
);

// ─── TASK TOOLS ───

server.tool(
  "get_tasks",
  "Get the user's active tasks from Jinike's task management system. Returns tasks sorted by priority and due date.",
  {
    status: z
      .enum(["pending", "in_progress", "completed", "cancelled"])
      .optional()
      .describe("Filter by task status (default: active tasks)"),
    priority: z
      .enum(["low", "medium", "high", "urgent"])
      .optional()
      .describe("Filter by priority level"),
  },
  async ({ status, priority }) => {
    try {
      const params = new URLSearchParams();
      if (status) params.set("status", status);
      if (priority) params.set("priority", priority);

      const data = (await jinikeAPI(`/tasks?${params.toString()}`)) as {
        tasks: Array<{
          id: string;
          title: string;
          status: string;
          priority: string;
          due_date: string | null;
          created_at: string;
        }>;
      };

      const tasks = data.tasks || [];
      if (tasks.length === 0) {
        return { content: [{ type: "text", text: "No tasks found." }] };
      }

      const formatted = tasks
        .map((t) => {
          const due = t.due_date
            ? `Due: ${new Date(t.due_date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}`
            : "No deadline";
          return `- ${t.title} [${t.priority}] (${t.status}) | ${due} | ID: ${t.id}`;
        })
        .join("\n");

      return { content: [{ type: "text", text: `Active tasks:\n${formatted}` }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to get tasks: ${error instanceof Error ? error.message : "Unknown error"}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "create_task",
  "Create a new task in Jinike's task management system.",
  {
    title: z.string().describe("Task title - clear and actionable"),
    priority: z
      .enum(["low", "medium", "high", "urgent"])
      .optional()
      .describe("Task priority (default: medium)"),
    dueDate: z.string().optional().describe("Due date in ISO format or natural language"),
    description: z.string().optional().describe("Additional task details"),
  },
  async ({ title, priority, dueDate, description }) => {
    try {
      const data = (await jinikeAPI("/tasks", "POST", {
        action: "create",
        title,
        priority: priority || "medium",
        dueDate: dueDate || null,
        description: description || null,
      })) as { task: { id: string; title: string; priority: string; due_date: string | null } };

      const task = data.task;
      const dueStr = task.due_date
        ? ` Due: ${new Date(task.due_date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}.`
        : "";

      return {
        content: [{ type: "text", text: `Task created: "${task.title}" [${task.priority}].${dueStr}` }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to create task: ${error instanceof Error ? error.message : "Unknown error"}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "complete_task",
  "Mark a task as completed in Jinike's task management system.",
  {
    taskId: z.string().describe("The task ID to mark as complete"),
  },
  async ({ taskId }) => {
    try {
      const data = (await jinikeAPI("/tasks", "POST", {
        action: "complete",
        taskId,
      })) as { task: { title: string } };

      return {
        content: [{ type: "text", text: `Task completed: "${data.task.title}". Nice work.` }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to complete task: ${error instanceof Error ? error.message : "Unknown error"}` }],
        isError: true,
      };
    }
  }
);

// ─── BRIEFING TOOL ───

server.tool(
  "daily_briefing",
  "Get a comprehensive daily briefing combining email highlights, calendar events, and task status into a single prioritized overview.",
  {},
  async () => {
    try {
      const data = (await jinikeAPI("/chat", "POST", {
        message: "Brief me on my day. Include my calendar, email highlights, and task status.",
      })) as { message: string };

      return { content: [{ type: "text", text: data.message }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to generate briefing: ${error instanceof Error ? error.message : "Unknown error"}` }],
        isError: true,
      };
    }
  }
);

// ─── RESOURCES ───

server.resource(
  "jinike-status",
  "jinike://status",
  { title: "Jinike Connection Status", description: "Shows which services are connected to Jinike", mimeType: "application/json" },
  async () => ({
    contents: [
      {
        uri: "jinike://status",
        text: JSON.stringify({
          server: "jinike-mcp",
          version: "1.0.0",
          api_url: JINIKE_URL,
          api_key_configured: !!JINIKE_API_KEY,
        }),
      },
    ],
  })
);

// ─── PROMPTS ───

server.prompt(
  "morning-briefing",
  "Get a comprehensive morning briefing from Jinike",
  () => ({
    messages: [
      {
        role: "user" as const,
        content: {
          type: "text" as const,
          text: "Good morning. Brief me on my day. What meetings do I have, what emails need attention, and what tasks are overdue or due today? Prioritize by urgency.",
        },
      },
    ],
  })
);

server.prompt(
  "email-draft",
  { recipient: z.string(), purpose: z.string() },
  ({ recipient, purpose }) => ({
    messages: [
      {
        role: "user" as const,
        content: {
          type: "text" as const,
          text: `Draft an email to ${recipient} about ${purpose}. Write it in my authentic voice - no AI filler phrases, active voice, specific and concise. Show me the draft with To, Subject, and Body.`,
        },
      },
    ],
  })
);
// ─── START SERVER ───

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Jinike MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Server failed to start:", error);
  process.exit(1);
});
