// The other tests run against a made-up backend. This one compares the calls with the real one:
// Tauri only notices a wrong name when the user gets there, and a missing optional argument never.
import ts from "typescript";
import { expect, test } from "vitest";

const rustFiles = import.meta.glob<string>("../src-tauri/src/**/*.rs", {
  query: "?raw",
  import: "default",
  eager: true,
});
const callers = import.meta.glob<string>(["./backend.ts", "./measure.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
});
const demo = Object.values(
  import.meta.glob<string>("../site/demo/backend.ts", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
).join("\n");
const rust = Object.values(rustFiles).join("\n");

/** Tauri fills in arguments of these types itself. */
const INJECTED = ["AppHandle", "Request", "State"];

const camelCase = (name: string) =>
  name.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());

/** The commands of the app with the names of their arguments. */
function offered() {
  const [, handler] = /generate_handler!\[(.*?)\]\)/s.exec(rust)!;
  const names = [...handler.matchAll(/\w+::(\w+)/g)].map(([, name]) => name);
  const commands = rust.matchAll(/#\[tauri::command.*?\]\s*pub (?:async )?fn (\w+)\((.*?)\)/gs);
  const parameters = new Map([...commands].map(([, name, list]) => [name, list]));
  return new Map(
    names.map((name) => {
      const own = [...parameters.get(name)!.matchAll(/(\w+): (\w*)/g)];
      const sent = own.filter(([, , type]) => !INJECTED.includes(type));
      return [name, sent.map(([, argument]) => camelCase(argument)).sort()];
    }),
  );
}

/** Every function of the app with its name. */
const functions = () =>
  [...rust.matchAll(/^( *)(?:pub )?(?:async )?fn (\w+)[^]*?^\1\}$/gm)].map(([text, , name]) => ({
    name,
    text,
  }));

/** The commands that reach the saved data, the login or Jira, also through other functions. */
function users() {
  const all = functions();
  const known = new Set<string>();
  for (let count = -1; count < known.size;) {
    count = known.size;
    const uses = new RegExp(
      `LocalStore|(?<!Part::)Background|account::|(?<![\\w.]|fn )(?:${[...known].join("|") || "-"})\\(`,
    );
    for (const { name, text } of all) if (uses.test(text)) known.add(name);
  }
  return [...offered().keys()].filter((name) => known.has(name));
}

/** All calls of this function that name what they call, with their second argument. */
function callsOf(callee: string, files = Object.values(callers)) {
  const calls: [string, ts.Expression | undefined][] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const [name, payload] = node.arguments;
      if (node.expression.text === callee) calls.push([(name as ts.StringLiteral).text, payload]);
    }
    ts.forEachChild(node, visit);
  };
  for (const code of files) visit(ts.createSourceFile("", code, ts.ScriptTarget.Latest));
  return calls;
}

test("calls exactly the commands that Rust offers", () => {
  const called = new Set(callsOf("invoke").map(([name]) => name));
  expect([...called].sort()).toEqual([...offered().keys()].sort());
});

test("the demo on the website answers every command", () => {
  const answered = [...demo.matchAll(/case "(\w+)":/g)].map(([, name]) => name);
  // Nobody measures the demo.
  const called = callsOf("invoke", [callers["./backend.ts"]]).map(([name]) => name);
  expect(called.length).toBeGreaterThan(0);
  expect(answered).toEqual(expect.arrayContaining(called));
});

test("sends every command the arguments that Rust expects", () => {
  const commands = offered();
  for (const [name, payload] of callsOf("invoke")) {
    // Only gets the bytes of a file.
    if (name === "add_to_upload") continue;
    const properties = payload ? (payload as ts.ObjectLiteralExpression).properties : [];
    const sent = properties.map((property) => (property.name as ts.Identifier).text);
    expect(sent.sort(), name).toEqual(commands.get(name));
  }
});

test("listens only to events that Rust sends", () => {
  const constants = new Map(
    [...rust.matchAll(/const (\w+): &str = "(\w+)"/g)].map(([, name, value]) => [name, value]),
  );
  const sent = [...rust.matchAll(/\.emit\((?:"(\w+)"|(\w+))/g)].map(
    ([, name, constant]) => name ?? constants.get(constant),
  );
  const heard = callsOf("listen").map(([name]) => name);
  expect(heard.length).toBeGreaterThan(0);
  expect(sent).toEqual(expect.arrayContaining(heard));
});

/** What does so without the account that the window shows, and why that is right. */
const WITHOUT_ACCOUNT = new Map([
  ["read_session", "The window learns from it which account is saved."],
  ["check_login", "Counts what stays behind with the saved account, whatever the window shows."],
  ["check_site", "Nobody is logged in to the site yet."],
  ["uses_token", "Compares with the login that Fettle has, whatever the window shows."],
  ["log_in", "Changes the account."],
  ["log_out", "Changes the account."],
  ["sync_status", "The answer says which account it is about."],
  ["finish_upload", "The account came with `begin_upload`."],
  ["change_issues", "Only for measurements, which have a database of their own."],
]);

test("every command that reaches the saved data, the login or Jira names the account", () => {
  const commands = offered();
  const all = users();
  // It does so through two other functions.
  expect(all).toContain("open_attachment");
  // It needs no saved data.
  expect(all).toContain("show_lists");
  const unnamed = all.filter((name) => !commands.get(name)!.includes("account"));
  expect(unnamed.sort()).toEqual([...WITHOUT_ACCOUNT.keys()].sort());
});
