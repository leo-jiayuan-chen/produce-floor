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

- A Jira site with Jira Service Management. Rovo is needed only for the agent
  in step 3 of Try it; see [Rovo](#rovo) if your site does not have it.
- Site admin rights, to install the app and create a service project.
- Nothing else. The app makes no LLM calls of its own, and Confluence is not
  needed.

## Install

1. Open the install link from the submission page and pick your site.
2. Accept the permissions. Each one is explained under
   [Permissions](#permissions).

## Set up (about 2 minutes)

1. On a new site, Jira first shows its own wizard for your first project or
   space. Skip it, or pick any template; the app does not use that project.
2. In Jira, open **Apps → Produce Floor**. The first visit builds the demo
   store, which takes a few seconds.
3. In the **Connect a service project for floor reports** box, create a new
   project: give it a key such as `PF` and a name, then press **Set up
   project**. It takes about 20 seconds, and the box says "Creating the
   service project..." until it is done. Then it shows the project, the link
   to its customer portal and the request type reports go to. We suggest a
   new project rather than one you already use: the app triages every new
   request in the project it is connected to. (**Use project** connects an
   existing service project instead.)
4. Put **Report a floor problem** on the portal (about a minute). Set-up
   adds this request type, which asks only for a summary, but Atlassian's API
   cannot place a new request type on the portal, so Jira files it under
   **Unassigned** in **Project settings → Request types** (the **Open request
   types** link in the box goes there). It needs two steps:
   1. Open a category such as **Service requests**, choose **Assign request
      types**, tick **Report a floor problem**, then **Continue** and
      **Confirm**.
   2. In that category, open the row menu of **Report a floor problem**,
      choose **Portal group**, pick a group such as **General** and save.

   The box says when this is still to do; the note stays until you dismiss
   it.
5. Optional: choose a name under **I'm on the roster as**. Work routed to that
   person is then assigned to you in Jira.

Until a project is connected, the report panel appears on every portal's
request forms. Once it is connected, it appears only on that project's portal.

## Try it

### 1. Report something from the portal

1. Open the customer portal link from the set-up box, or
   `https://<your-site>.atlassian.net/servicedesk/customer/portals` and choose
   your project. (On a new site that page can be Jira's help center with
   placeholder content; your project is listed in its top bar.) Pick **Report
   a floor problem**. The **What did you find?** panel is on the form.
2. Pick **Damaged stock**, a zone, a product, a quantity and how bad it is.
   Give the request a summary and send it. Other request types work too, but
   the ones that come with a project template may ask for fields of their own.
3. Open the same request in the project's queue in Jira (the agent view).
   Within a few seconds it has a priority (P1 to P4 map to Highest, High,
   Medium and Low), labels for the type, zone and product (such as
   `pf-damaged`, `pf-zone-berries`, `pf-strawberry`), an internal note with
   the suggested action and the money at risk, a short reply to the reporter
   saying who has it and by when, and an assignee if you linked yourself in
   step 5 of the set-up.
   Work goes to whoever is rostered at the store's local time (Sydney). The
   demo roster has a night fill from 22:00 to 04:00 Sunday to Friday; when
   nobody is on, the clock waits for the next shift, and the note says so.
4. Reload the floor page. The report shows in its zone and the totals at the
   top move.

Also worth trying:
- A **Hazard** (wet floor) comes in as P1 (Highest) and shows as a red banner
  on the floor page.
- Report the same damaged product twice within two hours (an empty shelf:
  within four hours). The second one is tagged as a possible duplicate, its
  stock is not counted twice, and its note says the first report covers it.
  In Jira the second request is linked to the first as a duplicate.
- Send a request without touching the panel, with only a summary such as
  "6 punnets of strawberries mouldy in berries". The app reads it from the
  text, and the note says what it read. With something missing, for example
  just "strawberries mouldy", it asks the reporter for the quantity in a
  comment.

### 2. Work the floor

On the floor page, select a zone to see its open items, each with a next step
(dump, mark down 30% or 50%, value bag, restock, out until the next delivery).
Pick one and the request is updated in Jira and closed. A short message under
the zone's numbers says what was done, to what, and the money, for example
"Dumped: 6 punnets Strawberries 250 g (PF-3). $14.88 shrink at cost. Closed in
Jira."

The markdown list covers stock near the end of its shelf life and lines that
will not sell in time. In each row the highlighted action (such as **30%
off**) is the recommended one and the plain ones next to it are the other
choices; pressing any of them records it straight away and shows the same
kind of message. A slow seller is marked down only for the part that will not
sell, so its row shows part of the batch, such as "8 of 59 bunches" of one
herb, with the reason **Slow seller**.

### 3. Ask the Rovo agent

Open Rovo chat and pick the **Produce Floor** agent (look under the agent list
or browse agents if it is not shown). It has seven actions: today's markdown
list, the shrink report, the shift handover, the status of one zone,
recording what was done, checking a new floor report and raising it. Rovo
asks you to confirm before an action records or raises anything: press
**Confirm** on its card. Reading the floor and checking a report need no
confirmation. Try:

- "What should I mark down this morning?"
- "How much did we lose this week, and where?"
- "Write the handover for the late shift."
- "What's going on in berries?"
- "Dump the blueberries in berries." The demo store opens with a damaged
  blueberry report in berries; this records the decision and closes it.
- "6 punnets of strawberries gone mouldy in the berry chiller." The agent
  checks the report, raises a request in the connected project once you
  confirm, and answers with the ticket, its priority, who has it, when it is
  due, the money at risk and what to do.
- "Wet floor near the salad cooler." A hazard needs only its zone, so it is
  raised as P1 straight away. "Water on the floor by the bananas" works the
  same way. Without a zone the agent lists the zones and asks which one.
- "No more avocados on the shelf in tropical." An empty shelf. Avocados are
  sold in Tomatoes & Avocados, so it is filed there, and the agent says so.
- "The bananas look bruised." Nothing says how much, so the agent asks
  before it raises anything. Bananas are sold by weight: answer "about 3 kg";
  an answer like "8 hands" is asked again in kg.

The agent's numbers come from the same code as the floor page; it does not
estimate them. A Rovo skill (`produce-floor-rules`) explains the rules behind
its actions.

### 4. Reset

**Load demo store** on the floor page asks once more, then rebuilds the demo
history up to the current time. Requests that came in through Jira are kept.
An open demo store that was loaded more than six hours ago, and has not been
used for two hours, reloads itself when the floor page opens, so the demo
requests are not all overdue.

## Rovo

Atlassian lists Rovo for apps on Standard, Premium and Enterprise plans, so a
site on a Free plan may not have it: there is no Rovo button in Jira's top
bar. An organization admin manages which apps have Rovo in Atlassian
Administration under **AI and Rovo → Access**. Atlassian's page
[Manage Rovo access](https://support.atlassian.com/organization-administration/docs/manage-rovo-access/)
explains it, and
[Access and check Rovo availability](https://support.atlassian.com/rovo/kb/how-to-access-and-check-rovo-availability-on-atlassian-cloud/)
covers sites where it is not available yet.

Without Rovo, everything in steps 1, 2 and 4 of Try it still works: the
portal panel, triage in Jira, the floor map, the markdown list, shrink, the
shift handover card and recording decisions on the floor. Only the chat in
step 3 needs Rovo, and the floor page hides its buttons that open Rovo chat
when Rovo is off.

## Permissions

The app asks for these scopes in `manifest.yml`:

- `storage:app`: keeps the demo store, floor reports, roster links, the
  markdown and shrink ledger and the app's settings in Forge storage.
- `read:jira-work`: reads new requests, their comments, the connected
  project and the site's issue link types, to triage them.
- `write:jira-work`: sets the priority, assignee and labels, adds the triage
  and decision notes and the reply to the reporter, links duplicate requests,
  stores the triage on the request and closes it when the work is done.
- `read:jira-user`: reads who is signed in and who can be assigned in the
  project, so work goes to the right person.
- `manage:jira-configuration`: creates the service project in set-up.
- `read:servicedesk-request`: finds the connected project's service desk, so
  the report panel shows only on its portal.
- `write:servicedesk-request`: raises a request when someone reports a
  problem through the Rovo agent.
- `read:requesttype:jira-service-management`: reads the project's request
  types and their fields, to find one that needs only a summary.
- `write:requesttype:jira-service-management`: adds the **Report a floor
  problem** request type in set-up.
- `report:personal-data`: reports the Atlassian account IDs the app keeps
  once a week, as Atlassian asks of apps, so closed accounts can be removed.

The app reaches no hosts outside Atlassian. What it stores and for how long is
in [PRIVACY.md](PRIVACY.md).

## Notes

- Store times follow the demo store's time zone (Australia/Sydney).
- Five of the seven actions are also exposed as MCP tools (`rovo:mcp`): the
  markdown list, shrink report, shift handover, zone status and recording a
  decision. Checking and raising a report stay in Rovo chat. An external MCP
  client may need a site admin to turn the app's tools on first.
