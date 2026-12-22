# Atlas client

This folder is reserved for the shared TypeScript client for browsers and Node. Its [contract](../../core/docs/api.md#client-library) lives with the Atlas API.

The client connects to Core, checks messages, matches replies and keeps one local picture per connection. It updates related records together before notifying readers. Core decides which records change. The [Atlas Protocol](../../protocol/README.md) defines the shared meanings of Asset records.

The Interface, Gateway, Plugins and direct Simulator operator use this client. The [Fieldlink SDK](../../gateway/docs/fieldlinks.md#fieldlink-sdk) handles the separate boundary between a Gateway and its Fieldlink.
