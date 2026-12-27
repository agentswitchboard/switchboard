---
name: verify-auth
description: "Use when checking that a feature of Switchboard really works, before a merge, on staging or after a deploy: signing in on the website and the command line, organizations and people, machines, approvals, boards and inbox, the assistant. Also holds the checks of single components, such as page performance, the self-hosted pair and UI taste. Not for delivery acceptance or review."
---

# Verify Switchboard

A feature check uses Switchboard the way a person does, in a real browser or the real command line, on both hosts (workerd with D1, and Node with SQLite).

[VERIFICATION.md](../../../VERIFICATION.md) says which features a change needs. [RELEASE.md](../../../RELEASE.md) section 3 says which ones a release needs on staging. This skill says how to run them.

## Features

| Feature | What must be true | Page |
| --- | --- | --- |
| Sign-in | A person signs in on the website and on the command line, and nobody else does | [Sign-in](references/feature-sign-in.md) |
| People | A person makes an organization, chooses it and manages who is in it | [People](references/feature-people.md) |
| Machines | A Mac joins, stays joined through a passing fault, and stops when it is revoked | [Machines](references/feature-machines.md) |
| Approvals | A person sees what an agent asks for, answers, and sees that the answer counted | [Approvals](references/feature-approvals.md) |
| Boards | A person reads and writes on the boards and in the inbox | [Boards](references/feature-boards.md) |
| Assistant | A person asks the assistant on the website, and it answers and proposes | [Assistant](references/feature-assistant.md) |

Load [Journeys and how to run them](references/journeys.md) once for the prerequisites and entries, then only the pages of the features you check. It also lists the checks of one component and the routes that do not run.

What the agents and their sessions do is checked in the Router's repository, by its `verify-codex-router` skill.

## Report

Name the commit, the target, both hosts, each command with its exit code and counts, and the report's place. Give every check as passed, failed or not run; a skipped test did not run. Results go into the task's evidence, never into this skill.
