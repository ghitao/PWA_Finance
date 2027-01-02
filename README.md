# React + TypeScript + Vite

## Add Bill upload

Add Bill sends authenticated multipart requests with `action=uploadBill`, `file`, and `message` to `VITE_BILL_UPLOAD_URL`. When unset, it uses the configured `VITE_DB_API_URL` (or its default db-api URL). The receiving endpoint must support this action and multipart requests. Only images wider than 1600 pixels are resized and converted to JPEG at quality 0.82; smaller images are sent unchanged. No file-size threshold is configured.

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `oxlint-tsgolint` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.

## Local SQLite command

This app now includes a UI command to test a local SQLite database directly in the browser.

### Run

```bash
npm install
npm run dev
```

### Try it

1. Open the app in the browser.
2. Click the vertical menu button (`⋮`) in the top-right corner.
3. Go to `Comenzi`.
4. Click `Incarca baza SQLite locala` and select a `.db`, `.sqlite`, or `.sqlite3` file.
5. The app shows the SQLite version and detected table names.

