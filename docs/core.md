# Core

What Core does, from start to stop.

## What Core does

- Start a Run with a fresh shared picture.
- Check who is connecting and what they may do.
- Register Gateways, Assets and Plugins, and give them IDs.
- Track who is in contact.
- Accept reports, Tasks and settings.
- Work out Observation regions.
- Store geo features and files.
- Serve map data.
- Stream the shared picture: the whole picture to the Interface and Plugins, and to each Gateway only its own Assets, Tasks and queues.
- Record every accepted change in the Run log.

## Run log

Core records every accepted change during a Run, and keeps the log on disk afterwards.

The log is the source of truth. Core writes each change to the log, and builds the shared picture from those changes.

Each line records when Core accepted the change and who sent it: a username, Plugin ID or Gateway ID, or Core itself for changes it makes, such as marking a Gateway out of contact.

The log holds only changes to the shared picture. Accounts and API keys live in SQLite and never enter the log.

Each log line is also the change Core streams, one for one. Every program applies changes with the same Protocol package function. So a late report with an older time still reaches the Interface, and the package ignores it as Core does. Replaying a Run log through the package rebuilds the picture.

## History

Core lets the Interface list Runs and read the history of every change to the shared picture in a selected Run. This includes Asset Positions, Task updates and Observations. A person who connects halfway through a Run can see the entire trail from the first reported Position.

Past Runs are read-only. Looking at yesterday's operation leaves today's live picture and Tasks alone.

## Tasks

| State | Set by | Meaning |
|---|---|---|
| pending | Core | Core accepted the request. |
| queued | Asset | Waiting in the Asset's queue. |
| running | Asset | The Asset started it. |
| done | Asset | Finished. |
| failed | Asset | Refused or failed. Reason required. |
| cancelled | Asset | The Asset confirmed it stopped. |

- Only the Asset moves a Task past pending.
- Cancel is a request. The Asset decides the outcome.
- A new reason on a running Task updates it.
- A new Task joins the end of the Asset's queue.
- The confirmed queue lists the running Task first, then queued Tasks in order. Finished Tasks drop out.
- Reordering moves only Tasks that haven't started. A running Task keeps running.
- The Asset adopts the wanted queue as sent: it adds new Tasks and takes the new order. It refuses a Task only by reporting it failed with a reason. That includes a queued Task that can't run when its turn comes.
- When an Asset fails, it handles the failure itself, such as returning home. Core adds nothing for it.
- When a Task starts, it moves to first place in both the wanted and the confirmed queue. The requested order of waiting Tasks stays.
- When an Asset reboots, it reports every Task in the first wanted queue it receives after re-registering failed with the reason "rebooted": running, queued and pending, including Tasks sent during the reboot. Atlas does not resume work after a reboot, for now (see [Principles](principles.md)). People send new Tasks.
- Core accepts Tasks for an out-of-contact Asset. They stay pending and go out when contact returns.
- Anyone who can send work can also cancel, reorder, and pause or unpause an Asset: Operators, Admins and Plugins.

## Contact and waiting

- While an Asset is out of contact, its queue and unfinished Tasks show as stale. New Tasks are pending and also show as stale. Contact returning clears the stale marks. Only the Asset can advance the work.
- Core keeps what was asked for (queue order, settings) apart from what the Asset confirmed. While they differ, or a Cancel is unanswered, the Asset shows as awaiting Asset.

## Roles

- **Operator**: watch everything, send work (Tasks, Plugin jobs and pause), upload files, edit geo features, change own password.
- **Admin**: everything an Operator can do, plus accounts, API keys and the operating area.

Plugins are trusted to send work. Gateways only relay. Each API key is made for one kind of program: Gateway or Plugin. The Interface uses no API key.

During install, the Core CLI creates the first Admin account and asks for a username and password. Left blank, they default to `admin` and `password`.

## Accounts

- An Admin can create an account (username, password, role), reset its password, change its role and delete it. Each of these ends that person's open sessions.
- Things a deleted person made keep their username.
- Core stores usernames in lowercase, so they are unique whatever the case.
- On the Core machine, the Core CLI can reset any account's password, which ends its sessions, or create another Admin. This is the way back in when no Admin can sign in.

## API keys

- Only an Admin makes API keys, in the Interface, choosing Gateway or Plugin and a label. For a Plugin, the Admin pastes the key into the Core CLI when installing it.
- A key is shown once. Core stores only a hash of it. The key list shows label, kind and creation time, never the key.
- An Admin can delete a key. Core closes that program's connection straight away. A Gateway's Assets go out of contact. Core then refuses new Tasks for those Assets and new jobs for that Plugin.

## Settings

- Core's config file holds only what Core needs to start: port, data folder, certificate (see [Certificates](systems.md#certificates)), allowed Interface addresses and an optional network address. The Core CLI edits it.
- Core accepts connections only from its own machine, plus the network address if one is set, so Gateways on other machines can connect. An open Run always stays local.
- Everything else is set in the Interface by an Admin and saved by Core: tile provider, terrain provider and operating area.
- Plugin settings belong to the Core CLI. See [plugins.md](plugins.md#running).

## Between Runs

| Carries over | Starts fresh |
|---|---|
| Accounts and passwords | Login sessions |
| API keys | Gateway, Asset and Plugin registrations |
| Core settings | Tasks, queues and Asset settings |
| Map cache and operating area | Observations, geo features and files in the picture |
| ID counters | Shared picture |

Old Run logs and uploaded files stay on disk. Core never loads an old Run's state into a new Run.

## Shared picture

Holds 10 kinds of records:

- Gateways: ID, name, contact
- Assets: name, Gateway ID, description, contact, Command availability, latest reports, settings
- Plugins: ID, name, contact, declared job types
- Tasks, including finished ones
- Plugin jobs, including finished ones (the small job record only)
- Task queues: wanted and confirmed
- Observations
- Geo features
- Files
- Operating area: outline and download progress

Tracks join once fusion is designed.

Nothing leaves the picture during a Run: finished Tasks, switched-off Assets and old Observations all stay.

Every Task, job, geo feature and file records who made it: a username or a Plugin ID. A file from an Asset records the Asset ID.

A program that connects gets the whole picture, then only changes. A Gateway gets only its own part (see [gateway.md](gateway.md#what-flows-each-way)). On reconnect, a program gets its picture again in full.

## Repeat Observations of one thing

A source groups its own Observations of the same thing into a thread. Every Observation belongs to a thread. A one-off sighting is a thread of one. Example: an ADS-B receiver knows two sightings are the same plane from the call sign. Fusion decides across sources.

A source can group two different things by mistake. Atlas does not try to catch that. Build Assets well.

The shared picture holds only the latest Observation of each thread: the one with the newest observed time, not the last to arrive. The full thread is in the Run log. The Interface fetches a thread's history when it needs it, for example to draw a trail, and never all at once.

A thread lasts one Run. After Core restarts, sources start new threads.

## How Core judges contact

- A Gateway is in contact while its heartbeat keeps arriving. See [gateway.md](gateway.md).
- A Plugin is judged the same way as a Gateway.
- Core uses the contact report from the Asset's Gateway. An Asset behind an unreachable Gateway is out of contact.
- Before the first report, contact is unknown.
