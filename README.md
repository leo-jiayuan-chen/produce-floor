# Produce Floor

Produce Floor gives a supermarket produce team what a service desk gives IT:
every damaged punnet, empty shelf, wrong price tag and wet floor goes to
whoever is on shift, with a due time, the next step and, for stock, the money
at risk.

It is a Forge app for Jira Service Management and Rovo. Staff report problems
on the customer portal. The app triages each request in Jira, puts it on a
map of the floor, works out today's markdown list and keeps a running total of
what the department is losing. A Rovo agent answers questions about the floor
and raises and closes reports from chat.

## Fastest path

Just looking? Steps 1 and 2 are enough. The demo store builds in a few
seconds, and the floor map, markdown list, shrink report and shift handover
work with no set-up. Steps 3 to 6 are for raising your own reports.

1. Install the app from the link on the submission page.
2. In Jira, open **Apps** in the left sidebar and choose **Produce Floor**. The
   floor map works straight away with the demo store.
3. Press **Set up project** in the box under the totals (about 50 seconds).
4. Put the **Report a floor problem** request type on the customer portal
   (about 2 minutes of clicks in Jira; see [Set up](#set-up)).
5. Raise a report on the portal and check it in Jira and on the floor map
   ([Try it 1](#1-report-a-problem-from-the-portal)).
6. Act on it from the floor page ([Try it 2](#2-work-the-floor)).
7. If your site has Rovo, ask the Produce Floor agent
   ([Try it 3](#3-ask-the-rovo-agent)).

Steps 1 to 6 take about 15 minutes.

The store itself is a generated demo, "Demo Fresh Market": 11 zones
(10 on the floor and a markdown shelf), 42 products with cost and shelf
prices, a weekly roster of nine people and 30 days of history. No real store's
data is used.

## What you need

- A Jira Cloud site with Jira Service Management.
- An account that is a site admin, to install the app and create a service
  project, and that has Jira Service Management access as an agent, to open
  the queue and edit request types.
- Rovo is optional. Only Try it 3 needs it. The free Codegeist development
  site (`forge site provision`) has Rovo on; a standard Cloud trial may not.
  A quick check: once the app is installed, the zone panel on the floor page
  shows an **Ask Produce Floor** button only when Rovo is on for the app. See
  [Rovo](#rovo).
- Nothing else. The app makes no LLM calls of its own, reaches no hosts
  outside Atlassian, and does not need Confluence.

## Install

1. Open the [install link](https://developer.atlassian.com/console/install/59b3e92b-2148-4148-80f9-745e60c6decb?signature=AYABePQYS1bYKU82KOwzpE%2Fxe%2BgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBAsh6nmMK6zF4jhPtueAvOgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDMTPGyhsJb18wnvFDQIBEIA7U%2Fd%2B2Oq1mW5StVkfVHXzz22grni%2B6ACa8k71HeqqHUZ9Mw8CfgePmbUHbOgnV06QqqOK06%2B5nUfvOekAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgG9n7rBhRv23LTqUE5F3gmlAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMh5JDVDI3N5XmIdP%2FAgEQgDuTqiOv8YudOSTmZoAGfLrP2HXC5gzMPP1wtIF6r2v77rtz1o68tDMGIlfwJEDjiFtAmtR9vgyA0bTbsgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEART3VkKtLtMiF8ipJpApvtcAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAw7GtMHpHQpx%2By76z4CARCAO%2BAkKZ6hWUJ6Ojf30PXOare80l%2Bs0JPMe7aVl4psnKgiRYlGMQf9%2BnlPEmsbvk9ZfDdsA4bVP7GV4zizAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJeuazhGM0qqePhvAq78g4T%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKYkX4zx1rRgTxiegJtVF0IJR7k72oCuhQ%2B%2FAWrVqfDRe%2FlcQXS79D%2B6bU%2BIxPInhclmos4%2F4b2KVwh6UI3qCY0UqE%3D&product=jira) and pick your site.
2. Accept the permissions. Each one is explained under
   [Permissions](#permissions).

## Set up

### Open the floor page

In Jira, open **Apps** in the left sidebar and choose **Produce Floor**. The
first visit builds the demo store, which takes a few seconds. The page shows
the store's totals at the top (**At risk today**, **Open items**,
**Overdue**), the set-up box, the floor map with a zone panel on the right,
and below them **Markdown today**, **Shrink this week** and **Shift
handover**. Early on a Monday (store time), until something is written off,
the middle card is **Shrink last week**.

On a brand new site Jira may first show its own wizard for a first project
or space. Skip it or pick any template. The app does not use that project.

### Connect a service project

1. In the box headed **Connect a service project for floor reports**, keep
   the name **Produce Floor** and key **PF**, or type your own. The key is 2
   to 10 letters or digits and starts with a letter.
2. Press **Set up project**. The box says "Creating the service project...
   This takes up to a minute." In our test it took about 50 seconds.
3. You should see: "Produce Floor (PF) is set up. Floor reports go to the
   request type Report a floor problem.", a **Customer portal** link and a
   yellow **Next step** note.

If a project is already connected, the box is one bar instead: **Floor
reports**, the project's name and key, and the buttons **Open queue**, **I'm
on the roster as**, **Change project** and **Load demo store**. Press
**Change project** to get the **Set up project** form. The site has one
floor, so once a project is connected, only its admins or a Jira admin can
change the project or load the demo store again.

**Or use** with **Use project** connects a service project you already have.
We suggest a new one: the app triages every new request in the connected
project.

### Put the request type on the portal

Set-up adds a request type, **Report a floor problem**, that asks only for a
summary. Jira's API cannot put a new request type on the customer portal, so
Jira files it under **Unassigned**, hidden from the portal. It takes two
changes in Jira, about 2 minutes:

1. In the yellow note, press **Open request types**. Jira opens in a new tab
   on the **Unassigned** request types list. It shows **Report a floor
   problem**, and its portal group says it is hidden from the portal.
   (This page is under **Project settings > Request management > Request
   types**. Some sites say **Space settings** instead of **Project
   settings**.)
2. In the left sidebar under **Request types**, open **Service requests**.
3. Press **Assign request types** at the top right. The dialog can show only
   a spinner for a few seconds.
4. Tick **Report a floor problem**, press **Continue**, then **Confirm**. A
   green message appears and the type is now in the Service requests list.
5. Find the **Report a floor problem** row in that list (rows can move, so
   look for the name) and open the **...** menu at the end of the row.
6. The menu has four headings. Under the last one, **Portal group**, choose
   **Edit**.
7. In **Assign to portal group**, tick **General** and press **Save**. No
   message appears. The row's portal group now shows General.

To check it worked, open the customer portal link: **Report a floor problem**
is in the list of request types. Then go back to the floor page tab. Within
a minute the yellow note goes away and the box says the request type "is on
the customer portal". **Dismiss** closes the box and its customer portal
link, so keep it until you have raised your first report.

### Optional: put yourself on the roster

Work goes to whoever is rostered for that zone at the store's local time.
To have later work for one of them assigned to you in Jira, pick that name
under **I'm on the roster as** in the set-up bar. An easy way to choose:
after your first report, its internal note says "On it:" and a name (see
Try it 1). The choice is saved at once, and the page says "You are on the
roster as ...". A name already linked to someone else's account can only be
taken by an admin. Until you link yourself, what you decide is booked to the
lead on shift, and the note on the Jira request says so.

## Try it

### 1. Report a problem from the portal

About 5 minutes. Times are the demo store's local time (Sydney), so who has a
report and when it is due depend on when you try it. Overnight in Sydney
(daytime in the US and Europe) only the night fill is on, or nobody.

1. Open the **Customer portal** link from the set-up box. The portal page has
   your project's name and lists the request types. Choose **Report a floor
   problem**.
2. Fill in the form:
   - **Summary**: `Mouldy strawberries in the berry chiller`
   - Under **What did you find?** choose **Damaged stock**.
   - **Where**: **Chilled Berries & Cherries**
   - **Product**: **Strawberries 250 g**
   - **How much**: `6` (punnets)
   - **How bad**: **Mould or leaking** (Grade C)

   Until every field is filled in, the panel says "Still needed: ...". Press
   **Send**.
3. On the floor page press **Open queue** and open the new request (for
   example PF-1). If the fields are still empty, refresh the page after a few
   seconds. Jira runs the app in the background, so when Jira is busy it can
   take a little longer. You should see:
   - Priority **High**. The app's P1 to P4 map to Highest, High, Medium and
     Low.
   - Labels `pf-damaged`, `pf-strawberry` and `pf-zone-berries`.
   - An internal note that starts like "P2 · High · respond by 21:40 (30
     min)", with "Do: Dump", "At risk: $14.88 at cost" and "On it:" with the
     rostered person.
   - A reply to the reporter such as "Thanks. Liam has this and will sort it
     by 21:40."
   - An assignee only if you put yourself on the roster under that name.
4. Reload the floor page. You should see **Open items** up by one, **At risk
   today** up by $14.88, and the request in the **Chilled Berries & Cherries**
   zone. If strawberries are already on **Markdown today**, At risk today goes
   up by less: the damaged punnets come off that batch.

### 2. Work the floor

About 2 minutes.

1. On the map, select the **Berries** zone. The panel on the right shows
   **Chilled Berries & Cherries**: money at risk, open and overdue counts, and
   each open item with a button for its next step.
2. On your strawberry request press **Dump**. You should see: "Dumped: 6
   punnets Strawberries 250 g (PF-1). $14.88 shrink at cost. Closed in Jira."
   In Jira the request is closed, with an internal note on what was done.
   Use your own request here and leave the demo blueberry report in this
   zone open: a Rovo example below uses it.
3. Below the map, **Markdown today** lists stock near the end of its shelf
   life and lines that will not sell in time. In each row the highlighted
   button (such as **30% off**) is the recommended action and the plain ones
   are the other choices. Press any of them. You should see a message such as
   "Marked down 50%: 2 punnets Raspberries 125 g. $3.83 recovered, $1.77
   shrink." The list can reorder after each action. A slow seller is marked
   down only for the part that will not sell, so its row shows part of the
   batch, such as "1 of 52 bunches", with the reason **Slow seller**.
4. Further down, **Shrink this week** shows what was written off by zone and
   product, and **Shift handover** shows who is on, what to do first, how many
   items were done this shift and the shrink booked this shift.

The next steps on the zone panel depend on the report: **Dump**, **30%
off**, **50% off**, **Value bag**, **Juicing bag**, **Restock**, **Out until
delivery**, **Reprint tag** for a price tag, **Mop + sign**, **Clear +
sign** or **Make safe** for a hazard, and **Close as duplicate** for a
possible duplicate.

### 3. Ask the Rovo agent

About 5 minutes. Needs Rovo on the site.

Open Rovo chat and pick the **Produce Floor** agent. Typing "Produce" in the
agent picker finds it. The floor page also opens it directly: **Ask Produce
Floor** in the zone panel and **Write it up in Produce Floor** on the Shift
handover card.

The agent has seven actions. Five only read: today's markdown list, the
shrink report, the shift handover, the status of one zone, and checking a
new report. Two change things: recording what was done and raising a report.
Before either of those runs, Rovo shows its own review card with **Confirm
selected** and **Cancel**. That card is Rovo's step for any action that
changes data. When a report is missing something, the agent asks one
question first and no card appears.

Questions (no card):

| Type this | You should see |
|---|---|
| What should I mark down this morning? | The lines from **Markdown today**: product, quantity, action, why and cost, then the totals at cost, recovered and shrink. The number of lines, the money at risk and the amount recovered match **Markdown today**. |
| How much did we lose this week, and where? | Shrink at cost and lost sales as two separate figures, each compared with the same days of last week, then the top zones, reasons and products. Early on a Monday (store time), before anything is booked, it gives last week and says so. |
| Write the handover for the late shift. | A handover from the current data: who is on, do first, open by zone, done this shift and shrink this shift, marked as of now. |
| What's going on in berries? | The zone's open items with due times and next steps, and its money at risk. |
| Write me a poem. | A one-line answer that it only helps with the produce floor. |

Changes (review card first, press **Confirm selected**):

| Type this | You should see |
|---|---|
| 6 punnets of strawberries gone mouldy in the berry chiller | A new request in your project, with its key, P2 (High), who has it, the due time, $14.88 at risk and Dump. If your portal report from Try it 1 is still open and under two hours old, the answer says this may be the same as that one and suggests Close as duplicate instead. |
| Wet floor near the salad cooler | A P1 (Highest) request in **Multideck: Herbs & Salad Leaves** with Mop + sign. A hazard needs only its zone, so there is no follow-up question. "Water on the floor by the bananas" works the same way. Without a zone ("there is water on the floor") the agent lists the zones and asks which one, with no card. |
| No more avocados on the shelf in tropical | An empty-shelf request filed under Tomatoes & Avocados, with a note that avocados are sold there and not in Bananas & Tropical. |
| Dump the blueberries in berries | The demo store's open blueberry report in berries is recorded as dumped. |

One question first (no card):

| Type this | You should see |
|---|---|
| 8 hands of bananas bruised | The agent asks how much that is in kg, because bananas are sold by weight. Nothing is raised. Answer with a weight, such as "about 3 kg", and it goes on as a normal report. |

The agent's figures come from the same functions as the floor page; it does
not estimate them. A Rovo skill, `produce-floor-rules`, gives it the rules
behind its actions.

### Start over

**Load demo store**, at the right end of the set-up bar, asks "Rebuild the
demo data up to now? Requests from Jira are kept." Press the red **Load demo
store**. You should see "Demo store loaded up to now. Requests from Jira were
kept."

## More to try

- Report a **Hazard** (for example **Wet floor**) on the portal. It comes in
  as P1 (Highest) and shows as a red banner at the top of the floor page.
- Raise a request with only a summary and leave the panel alone:
  `6 punnets of strawberries mouldy in berries`. The app reads it from the
  text, and its internal note has a line "Read from your text:" saying what
  it understood. With something missing, such as just `strawberries
  mouldy`, the app replies to the reporter asking for the quantity. A reply
  on the request with the amount gets it triaged.
- Report the same damaged product twice within two hours (an empty shelf:
  within four hours) while the first is still open. The second is tagged as
  a possible duplicate: its note says "Possible duplicate of" the first one
  and that the money at risk is counted there, not again, and in Jira it is
  linked to the first as a duplicate.

## Rovo

The free Codegeist development site from `forge site provision` comes with
Rovo, so the agent works there with no set-up. Elsewhere, Atlassian lists Rovo
for apps on Standard, Premium and Enterprise plans, so a site on the Free plan
may not have it. An organization admin turns Rovo on
for apps in Atlassian Administration under **AI and Rovo > Access**.
Atlassian's page
[Manage Rovo access](https://support.atlassian.com/organization-administration/docs/manage-rovo-access/)
explains it, and
[Access and check Rovo availability](https://support.atlassian.com/rovo/kb/how-to-access-and-check-rovo-availability-on-atlassian-cloud/)
covers sites where it is not available yet.

Without Rovo, everything except Try it 3 works: the portal panel, triage in
Jira, the floor map, the markdown list, shrink, the shift handover card and
acting on reports from the floor page. The floor page hides its buttons that
open Rovo chat when Rovo is off.

## Permissions

The app asks for these scopes in `manifest.yml`:

- `storage:app`: keeps the demo store, floor reports, roster links, the
  markdown and shrink ledger and the app's settings in Forge storage.
- `read:jira-work`: reads new requests, their comments, the connected
  project and the site's issue link types, to triage them.
- `write:jira-work`: sets the priority, assignee and labels, adds the triage
  and decision notes and the reply to the reporter, links duplicate requests,
  stores the triage on the request and closes it when the work is done.
- `read:jira-user`: reads who is signed in, to make them the lead of the
  project set-up creates.
- `manage:jira-configuration`: creates the service project in set-up.
- `read:servicedesk-request`: finds the connected project's service desk, so
  the report panel shows only on its portal.
- `write:servicedesk-request`: raises a request when someone reports a
  problem through the Rovo agent.
- `read:requesttype:jira-service-management`: reads the project's request
  types and their fields, to find one that needs only a summary and to see
  whether it is on the portal yet.
- `write:requesttype:jira-service-management`: adds the **Report a floor
  problem** request type in set-up.
- `report:personal-data`: reports the Atlassian account IDs the app keeps
  once a week, as Atlassian asks of apps, so closed accounts can be removed.

## Privacy

The app reaches no hosts outside Atlassian. What it stores and for how long
is in [PRIVACY.md](PRIVACY.md).

## Notes

- Store times follow the demo store's time zone (Australia/Sydney). The demo
  roster has a night fill from 22:00 to 04:00 Sunday to Friday. When nobody
  is on, the response clock waits for the next shift, and the note says so.
  A hazard keeps its clock from when it was reported.
- Until a project is connected, the report panel appears on every portal's
  request forms. Once one is connected, it appears only on that project's
  portal.
- An open demo store that was loaded more than six hours ago, and has not
  been used for two hours, reloads itself when the floor page opens, so the
  demo reports are not all overdue. Requests from Jira are kept, including
  ones from a project that was connected before.
- Five of the seven actions are also exposed as MCP tools (`rovo:mcp`): the
  markdown list, shrink report, shift handover, zone status and recording a
  decision. Checking and raising a report stay in Rovo chat. To connect an
  outside MCP client:
  1. A site admin opens admin.atlassian.com > the site > Connected apps >
     Produce Floor and presses **Enable tools** ("Expose tools to
     MCP-compatible apps").
  2. Point the client at
     `https://mcp.atlassian.com/forge/59b3e92b-2148-4148-80f9-745e60c6decb`
     (Streamable HTTP). It signs in with Atlassian OAuth: pick the site and
     press Accept.
  3. `tools/list` shows `get-markdown-list`, `get-shrink-report`,
     `get-shift-handover`, `get-zone-status` and `record-decision`. Each call
     runs as the signed-in user, so it can only do what they could do on
     the floor page.

## For developers

- `npm install`, then `npm test` runs the tests. Jira and Forge storage are
  replaced by in-memory fakes (`test/helpers/forge-fakes.js`), so no site is
  needed.
- `npm run build` bundles the two Custom UI pages into `static/*/dist`; then
  `forge deploy` and `forge install` as usual.
- `npm run eval` scores how the app reads a report typed as a sentence (Rovo
  chat, or a portal request without the panel). Each set is about 60
  staff-style reports written from the product list, blind to the code, with
  an answer key; one is said aloud to a chat assistant, with numbers as
  words. Four sets were used to fix the word lists. The fifth,
  `eval/holdout.json`, was written after that and scored once, after the
  fixes: 56 of 60 read right (7 of them by asking only for what the sentence
  left out), 2 asked for something the sentence had said, and 2 had a field
  read wrong. All four misses were hazards; damaged stock, empty shelves and
  price tags were 48 of 48.
- `node scripts/demo.js` prints the demo store, this morning's markdown list,
  how three sample reports are triaged and last week's shrink.
- `src/domain/` holds the rules as plain functions with no Forge imports:
  catalog, zones, roster, triage, expiry and markdowns, dispositions, shrink.
  `src/forge/` holds the Forge side: the floor page and portal resolvers,
  the issue trigger, the Rovo actions and the Jira calls. `static/floor` and
  `static/portal` are the two Custom UI pages, and
  `skills/produce-floor-rules` is the Rovo skill.
