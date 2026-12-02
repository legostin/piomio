# HTTP client: JSON highlighting and request parameters

Asked 2026-11-26: highlight JSON in requests and responses; let a saved request be called with only its parameters
(a photo's address, say) instead of its whole body, so an agent's context stays small.

## Why

An agent that calls the same API again rewrites the whole body each time, and the body goes through its context. The
`{{variables}}` were already there, but an agent could not see which ones a saved request takes without reading it in
full, and turning a request it had sent into a template meant writing the body out again.

## Decisions

- **Parameters are the request's `{{names}}`.** A saved request gets `params?: Param[]` (`name`, `description`,
  `default`): a description and a default for the names it holds, saved with it. Nothing has to be declared: a name in
  the request is a parameter by being there.
- **Order of values:** the call's `vars`, then the environment, then the parameter's default.
- **`http_saved` lists the parameters** each request still needs from a caller: the names the active environment does
  not fill, `(required)` when nothing does, `= "…"` for a default, the description after a dash. With `name`, the request
  in full and an example call. So an agent runs `http_send saved: "Upload photo", vars: {photoUrl: "…"}` without the body.
- **`vars` take any JSON value:** a string is put in as it is (escaped inside a JSON string), a number, an array or an
  object as JSON text, for a bare `{{tags}}` in a JSON body.
- **A template from what was sent:** `http_save` with `params: {photoUrl: {from: "https://…/cat.jpg", description}}`
  turns every place that value stands in the request (as written, JSON-escaped, form- or percent-encoded) into
  `{{photoUrl}}`, with `fromHistory` or over a saved request. A value that is not found is an error.
- **The history keeps a call's `vars`** (not the environment's): the page and `http_history` show what was given, and
  the search finds it.
- **The page:** a Variables tab shows when the request holds `{{…}}`: for each name, a value for this send (the
  environment's or the default shown as the placeholder), the default and the description saved with the request.
- **JSON highlighting** without a dependency: a small tokenizer (`ui/src/highlight.ts`) writes escaped HTML with
  classes for keys, strings, numbers, `true`/`false`/`null` and punctuation; `{{names}}` and `vault://` references get a
  mark of their own in any body. Used for the response body on the page, the chat card's body, and the request body
  editor (a highlighted layer under a transparent textarea in one grid cell, so the field grows with its text). Above
  200 KB a body is shown plain.

## Not done

- Each saved request as a tool of its own: every agent's tool list would grow with the library.
- Picking a part of a response (a JSON path) to shorten what comes back.
- Highlighting in the address field.
