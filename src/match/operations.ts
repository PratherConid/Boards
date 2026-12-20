import type { RemoteUpdate, ServerInfo } from "../ai/remote.js";
import { asBoolean, asString, type Fields, InvalidInput, nonnegativeInteger, requiredString } from "./input.js";
import { readMutation } from "./mutation.js";
import { readSearch, readSetup } from "./game-requests.js";
import { maxChatLength } from "./protocol.js";
import type {
  AccountView, ActivityChange, ActivityUpdate, ArchivePage, ChatMessage, MatchCursor, MatchDirectory, MatchUpdate,
  OnlineMatchPatch, OnlineMatchView, SignInView,
} from "./protocol.js";

export const apiPrefix = "/api";
const matchesPath = "/matches";
const matchPath = `${matchesPath}/:id`;
type View = OnlineMatchView | OnlineMatchPatch;
type Departure = OnlineMatchView | { left: true };
export type LiveEvents = { activity: ActivityUpdate; message: View };

function cursor(query: URLSearchParams, name: string) {
  const value = query.get(name);
  if (value === null) return undefined;
  if (!/^\d+$/.test(value)) throw new InvalidInput(`Invalid ${name} cursor.`);
  return nonnegativeInteger(Number(value), name + " cursor");
}

function updateQuery(query: URLSearchParams): MatchCursor | undefined {
  const after = cursor(query, "after");
  const chat = cursor(query, "chat");
  if (after === undefined && chat !== undefined) throw new InvalidInput("Supply the position cursor.");
  return after === undefined ? undefined : { after, chat };
}

function chatPage(query: URLSearchParams) {
  const through = cursor(query, "through");
  if (through === undefined) throw new InvalidInput("Supply a chat cursor.");
  return { through };
}

function credentials(body: Fields) {
  return { name: asString(body.name, "username"), password: asString(body.password, "password") };
}

const seat = (body: Fields) => ({ seat: nonnegativeInteger(body.seat, "seat") });
const invitation = (body: Fields) => ({ revision: nonnegativeInteger(body.revision, "invitation revision") });
const message = (body: Fields) => ({ text: requiredString(body.text, maxChatLength, "message").trim() });
const following = (body: Fields) => ({ following: asBoolean(body.following, "follow setting") });

// Only the success status is needed at runtime. Both hosts use the same reply type.
class Success<Reply> {
  declare private readonly value: Reply;
  constructor(readonly status = 200) {}
}

type Access = "public" | "account" | "account-or-local";
function route<Method extends "GET" | "POST", A extends Access>(method: Method, access: A) {
  return <Path extends string, Reply, Body = undefined, Query = undefined>(
    path: Path, response: Success<Reply>, body?: (fields: Fields) => Body, query?: (params: URLSearchParams) => Query,
  ) => ({ method, path, access, response, body, query });
}

const get = route("GET", "public");
const accountGet = route("GET", "account");
const publicPost = route("POST", "public");
const post = route("POST", "account");
const snapshot = new Success<OnlineMatchView>();
const departure = new Success<Departure>();

// A continuous search streams updates on the same endpoint as a single report.
const analysis = route("POST", "account-or-local")("/ai", new Success<RemoteUpdate>(), readSearch);

export const operations = {
  serverInfo: get(analysis.path, new Success<ServerInfo>()),
  me: get("/me", new Success<{ user: AccountView | null }>()),
  login: publicPost("/login", new Success<SignInView>(), credentials),
  register: publicPost("/register", new Success<SignInView>(201), credentials),
  logout: publicPost("/logout", new Success<{ user: null }>()),
  archive: accountGet("/archive", new Success<ArchivePage>(), undefined, q => ({ offset: cursor(q, "offset") ?? 0 })),
  directory: get(matchesPath, new Success<MatchDirectory>()),
  create: post(matchesPath, new Success<OnlineMatchView>(201), readSetup),
  view: get(matchPath, snapshot),
  messages: get(`${matchPath}/chat`, new Success<readonly ChatMessage[]>(), undefined, chatPage),
  join: post(`${matchPath}/join`, snapshot, seat),
  invite: post(`${matchPath}/invite`, snapshot, body => ({ ...seat(body), name: asString(body.name, "username") })),
  uninvite: post(`${matchPath}/uninvite`, snapshot, seat),
  accept: post(`${matchPath}/accept`, snapshot, invitation),
  decline: post(`${matchPath}/decline`, departure, invitation),
  leave: post(`${matchPath}/leave`, departure),
  cancel: post(`${matchPath}/cancel`, snapshot),
  follow: post(`${matchPath}/follow`, new Success<ActivityChange>(), following),
  chat: post(`${matchPath}/chat`, new Success<View>(), message, updateQuery),
  action: post(`${matchPath}/action`, new Success<MatchUpdate<View>>(), readMutation, updateQuery),
};

export const streams = {
  activity: accountGet("/activity", new Success<Pick<LiveEvents, "activity">>()),
  events: get(`${matchPath}/events`, new Success<LiveEvents>(), undefined, updateQuery),
};

export const routes = { ...operations, ...streams, analysis };
type Routes = typeof routes;
export type Operation = keyof typeof operations;
export type Stream = keyof typeof streams;
export type Body<K extends keyof Routes> = ReturnType<NonNullable<Routes[K]["body"]>>;
type Query<K extends keyof Routes> = ReturnType<NonNullable<Routes[K]["query"]>>;
export type Reply<K extends keyof Routes> = Routes[K]["response"] extends Success<infer Value> ? Value : never;
export type Decoded<K extends keyof Routes> = {
  id: Routes[K]["path"] extends `${typeof matchPath}${string}` ? string : undefined;
  body: Body<K>;
  query: Query<K>;
};

/** Callers may omit only the fields the operation can decode as undefined. */
type OptionalInputs<T> = { [P in keyof T as undefined extends T[P] ? never : P]: T[P] }
  & { [P in keyof T as undefined extends T[P] ? P : never]?: T[P] };
export type ParametersFor<K extends keyof Routes> = OptionalInputs<Decoded<K>>;
