# Produce Floor privacy policy

Effective date: 9 December 2026

Produce Floor is a Forge app for Jira Service Management and Rovo.

## What the app stores

Data is kept in Forge storage on Atlassian's platform, separately for each site:

- **Floor reports.** For each request in the connected service project: the request key, the report details (type, zone, product, quantity, priority, status, money figures), up to 500 characters of the request's summary and description, and the Atlassian account ID of the person who raised it.
- **Roster links.** The Atlassian account ID of anyone who picks a name under "I'm on the roster as", so work can be assigned to them.
- **Decisions and the markdown and shrink ledger.** What was done with stock, when, by which roster member, and the amounts recovered and lost.
- **App settings.** The connected project and its portal.
- **The demo store.** Generated, fictional data. It describes no real people or store.

The app also sets the priority and assignee on requests and adds comments and an issue property to them. These stay in Jira like any other change. Forge logs get short lines such as a request key or an error.

## What the app does not do

- It sends no data outside Atlassian. It has no permission to reach external hosts.
- It shares nothing with third parties and does no tracking or analytics.
- It calls no language model of its own. Agent chats, and the figures its actions return, are handled by Atlassian Rovo under Atlassian's terms.

## Who can see what

- People who can open the Produce Floor page in Jira, or use the agent in Rovo, see floor data: report types, zones, products, priorities and dollar amounts.
- The text written on a request appears on the floor page only for people who can browse the connected project. The agent does not return it.
- Portal customers see the zone and product lists in the report panel, and a comment if details are missing.

## How long data is kept

Until the app is uninstalled. Atlassian keeps an uninstalled app's Forge storage for 28 days, then deletes it.

A request deleted in Jira leaves the floor, and the text written on it is removed; its figures stay in storage, marked as deleted. **Load demo store** replaces the demo data and keeps reports tied to Jira requests.

## Closed Atlassian accounts

Once a week the app reports the account IDs it keeps to Atlassian, as Atlassian's privacy guidelines for apps ask. When Atlassian answers that an account was closed, the app removes that account ID from the roster links and from the reports that person raised.

## Contact

[CONTACT EMAIL]
