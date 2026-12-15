# n8n-nodes-upvoty

n8n community node for [Upvoty](https://upvoty.com) — feedback management platform.

Manage feedback, changelogs, roadmaps, and users directly from your n8n workflows.

## Installation

In your n8n instance, go to **Settings → Community Nodes** and install:

```
n8n-nodes-upvoty
```

Or install via CLI:

```bash
npm install n8n-nodes-upvoty
```

## Setup

1. In n8n, go to **Credentials → New Credential → Upvoty OAuth2 API**
2. Click **Connect** — you'll be redirected to Upvoty to authorize access
3. Select your project and approve — done

## Nodes

### Upvoty

Perform actions on your Upvoty project:

- **Feedback** — Create, Get, List, Update, Delete, Change Status, Archive/Unarchive
- **Feedback Comments** — Create, List, Delete
- **Feedback Votes** — Add, Remove, List
- **Changelog** — Create, Get, List, Update, Delete, Publish, Unpublish
- **Roadmap** — Create, Get, List, Update, Delete
- **Users** — Create, Get, List, Update

Dynamic dropdowns for categories, statuses, and tags — no need to look up IDs manually.

### Upvoty Trigger

Receive real-time events from Upvoty via webhooks. Supports 55 event types including:

- Feedback created, updated, deleted, status changed
- Votes and comments added
- Changelog published
- Roadmap items updated
- And more

## Rate limits and quota

Upvoty counts this node's API calls per minute and per month for each connected Upvoty project, so every workflow using that connection draws on the same allowance.

- **Per-minute limit** (`429 RATE_LIMITED`): the node waits for the time Upvoty gives in `Retry-After` and sends the request again, up to 3 times, waiting at most 60 seconds each time. On older n8n versions, which don't pass `Retry-After` through to the node, it waits 10, 20 and then 30 seconds. "Return All" pages are retried the same way, so a long list keeps the pages it already fetched. If Upvoty still refuses, the step fails with "Upvoty API rate limit reached".
- **Monthly quota** (`429 QUOTA_EXCEEDED`): the step fails right away with "Upvoty API monthly quota used up" and the time the quota resets. Retrying won't help until then.

## Resources

- [Upvoty API Documentation](https://api.upvotyfeedback.com/docs)
- [Upvoty Website](https://upvoty.com)

## License

MIT
