# Joplin Plugin API type definitions

These files are copied from the official Joplin plugin scaffold
([`generator-joplin`](https://www.npmjs.com/package/generator-joplin), MIT).
They are generated from `@joplin/lib` and should **not** be edited by hand.

- `index.ts` declares the global `joplin` object (`import joplin from 'api'`).
- `*.d.ts` provide typings for the plugin API.
- `types.ts` contains the API enums and interfaces.

To update them, regenerate the project with a newer `generator-joplin`
(or copy the `api/` folder from its `templates`).
