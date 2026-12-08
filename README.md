# Produce Floor

Produce Floor helps a supermarket produce department handle what happens on
the floor, using Jira Service Management and Rovo. Staff report damaged stock,
empty shelves, wrong price tags and hazards from a phone. The app triages each
report, puts it on a map of the floor, works out today's markdown list and
keeps a running total of what the department is losing.

Everything the app shows comes from a generated demo store ("Demo Fresh
Market"): 11 zones, 42 products with cost and shelf prices, a weekly roster
of nine people and 30 days of history. No real store's data is used.

## What you need

- A Jira site with Jira Service Management and Rovo turned on.
- Site admin rights, to install the app and create a service project.
- Nothing else. The app makes no LLM calls of its own, and Confluence is not
  needed.

## Install

1. Open the install link from the submission page and pick your site.
2. Accept the permissions. The app reads and writes Jira work items (to triage
   requests), reads users (to assign work), manages Jira configuration (to
   create the service project) and reads service desks (to keep its form on
   its own portal).

## Set up (about 2 minutes)

1. In Jira, open **Apps → Produce Floor**. The first visit builds the demo
   store, which takes a few seconds.
2. In the **Connect a service project for floor reports** box, create a new
   project: give it a key such as `PF` and a name, then press **Set up
   project**. We suggest a new project rather than one you already use: the
   app triages every new request in the project it is connected to.
   (**Use project** connects an existing service project instead.)
3. Optional: choose a name under **I'm on the roster as**. Work routed to that
   person is then assigned to you in Jira.

Until a project is connected, the report panel appears on every portal's
request forms. Once it is connected, it appears only on that project's portal.

## Try it

### 1. Report something from the portal

1. Open `https://<your-site>.atlassian.net/servicedesk/customer/portals`,
   choose the project you connected and pick any request type. The **Floor
   report** panel is on the form.
2. Pick **Damaged stock**, a zone, a product, a quantity and how bad it is.
   Give the request a summary and send it.
3. Open the same request in the project's queue in Jira (the agent view).
   Within a few seconds it has a priority (P1 to P4 map to Highest, High,
   Medium and Low), an internal note with the suggested action and the money
   at risk, and an assignee if you linked yourself in step 3 of the set-up.
   Work goes to whoever is rostered at the store's local time (Sydney). The
   demo roster has a night fill from 22:00 to 04:00 Sunday to Friday; when
   nobody is on, the clock waits for the next shift, and the note says so.
4. Reload the floor page. The report shows in its zone and the totals at the
   top move.

Also worth trying:
- A **Hazard** (wet floor) comes in as P1 (Highest) and shows as a red banner
  on the floor page.
- Report the same damaged product twice within two hours (an empty shelf:
  within four hours). The second one is tagged as a possible duplicate and its
  stock is not counted twice.
- Send a request without touching the panel, with only a summary such as
  "6 punnets of strawberries mouldy in berries". The app reads it from the
  text. With something missing, for example just "strawberries mouldy", it
  asks the reporter for the quantity in a comment.

### 2. Work the floor

On the floor page, select a zone to see its open items, each with a next step
(dump, mark down 30% or 50%, value bag, restock, out until the next delivery).
Pick one and the request is updated in Jira and closed.

The markdown list covers stock near the end of its shelf life and lines that
will not sell in time. A slow seller is marked down only for the part that
will not sell, for example Basil, "8 of 59 bunches".

### 3. Ask the Rovo agent

Open Rovo chat and pick the **Produce Floor** agent (look under the agent list
or browse agents if it is not shown). Try:

- "What should I mark down this morning?"
- "How much did we lose this week, and where?"
- "Write the handover for the late shift."
- "What's going on in berries?"
- "Dump the strawberries in berries." The demo store opens with a damaged
  strawberry report in berries; this records the decision and closes it.

The agent's numbers come from the same code as the floor page; it does not
estimate them. A Rovo skill (`produce-floor-rules`) explains the rules behind
the five actions it uses.

### 4. Reset

**Load demo store** on the floor page rebuilds the demo history up to the
current time. Requests that came in through Jira are kept.

## Notes

- Store times follow the demo store's time zone (Australia/Sydney).
- The same five actions are also exposed as MCP tools (`rovo:mcp`). An
  external MCP client may need a site admin to turn the app's tools on first.
