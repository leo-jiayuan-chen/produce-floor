# Produce Floor

Produce Floor runs the fresh produce department of a supermarket from Jira
Service Management and Rovo. Staff report damaged stock, empty shelves, wrong
price tags and hazards from a phone. The app triages each report, puts it on a
live map of the floor, works out today's markdown list and keeps a running
total of what the department is losing.

Everything the app shows comes from a generated demo store ("Demo Fresh
Market"): 11 zones, 42 products with cost and shelf prices, a weekly roster
of nine people and 30 days of history. No real store's data is used.

## What you need

- A Jira site with Jira Service Management and Rovo turned on.
- Site admin rights, to install the app and create a service project.
- Nothing else. The app does not use an LLM of its own, and Confluence is not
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
2. In the **Connect a service project for floor reports** box, either create
   a new project (give it a key such as `PF` and a name, then **Set up
   project**) or pick an existing service project and press **Use project**.
3. Optional: once a project is connected, choose a name under **I'm on the
   roster as**. Work routed to that person is then assigned to you in Jira.

## Try it

### 1. Report something from the portal

1. Open the customer portal of the project you connected and pick any request
   type. The **Floor report** panel sits on the form.
2. Pick **Damaged stock**, a zone, a product, a quantity and how bad it is.
   Give the request a summary and send it.
3. Within a few seconds the request gets a priority, an internal note with the
   suggested action and the money at risk, and an assignee if you linked
   yourself.
4. Back on the floor page the report shows in its zone, and the totals at the
   top move.

Also worth trying:
- A **Hazard** (wet floor) comes in as P1 and shows as a red banner.
- Report the same thing twice within a short time: the second one is tagged as
  a possible duplicate and does not count the stock twice.
- Send a request with no panel fields and only a plain summary such as
  "6 punnets of strawberries mouldy in berries". The app reads it from the
  text. If something is missing it asks the reporter in a comment.

### 2. Work the floor

On the floor page, select a zone to see its open items, each with a next step
(dump, mark down 30% or 50%, value bag, restock, out until the next delivery).
Pick one and the request is updated in Jira and closed.

The markdown list covers stock near the end of its shelf life and lines that
will not sell in time. A slow seller is marked down only for the part that
will not sell, for example Basil, "8 of 59 bunches".

### 3. Ask the Rovo agent

Open Rovo chat, choose **Produce Floor** and try:

- "What should I mark down this morning?"
- "How much did we lose this week, and where?"
- "Write the handover for the late shift."
- "What's going on in berries?"
- "Dump the strawberries in berries." (records the decision and updates the
  Jira request)

The agent's numbers come from the same code as the floor page; it does not
estimate them itself.

### 4. Reset

**Load demo store** on the floor page rebuilds the demo history up to the
current time. Requests that came in through Jira are kept.

## Notes

- Store times follow the demo store's time zone (Australia/Sydney).
- The report panel shows on every portal until a project is connected, then
  only on that project's portal.
- The same five Rovo actions are also exposed as MCP tools (`rovo:mcp`).
