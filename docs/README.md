# OpenRecord documentation

## Use the product

- Run the client record workflow. [Agency record runbook](product/agency-record-v1-runbook.md)
- Understand AI visibility and its measurements. [AI Search](product/ai-search.md)
- Learn how the agent works through marketing tasks. [Marketing operating loop](product/marketing-agent-operating-loop.md)
- See current product priorities. [Roadmap](product/roadmap.md)

## Run or develop OpenRecord

- Start the services and seed a local demo. [Local development](operations/local-development.md)
- Build and verify the macOS client. [Desktop guide](operations/desktop.md)
- Run the private browser host. [Agent browser](operations/agent-browser.md)
- Understand conversation search and organization. [Conversation tools](architecture/conversation-tools.md)
- Configure durable agent work and human review gates. [Agent workflows](architecture/agent-workflows.md)
- Configure a hosted installation. [Hosted pilot](operations/hosted-pilot-v1.md)
- Develop the public landing page. [Marketing website](operations/marketing-website.md)
- Check repository conventions and tests. [Contributing](../CONTRIBUTING.md)

## Reference and historical records

| Section | Contents |
| --- | --- |
| [Architecture](architecture/) | Product behavior, agent runtime, permissions, and data flow |
| [Engineering](engineering/) | Implementation notes, experiments, and [test fixture provenance](engineering/test-fixtures.md) |
| [Evidence protocol](protocol/README.md) | Evidence records, interventions, and re-observation |
| [Research](research/) | Offline experiments and preregistered protocols |
| [Validation](validation/) | Acceptance reports and supporting evidence from earlier milestones |
| [Legacy CLI](legacy-cli/README.md) | Install scripts, examples, and CLI release history |

Repository entry points stay at the root. Prompt templates stay beside the code
that loads them.

- [Reviewed connected actions](architecture/reviewed-connected-actions.md)

- [Browser session import](architecture/browser-session-import.md)
- [Browser chat continuations](architecture/browser-chat-continuations.md)
- [Service status](architecture/service-status.md)
