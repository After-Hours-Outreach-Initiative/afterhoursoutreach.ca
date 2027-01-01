import { expect, test } from "vitest";
import {
  applicationListUrl,
  applicationListState,
  applicationStatuses,
  directoryRole,
  directoryCountLabel,
  directoryListUrl,
  directoryView,
  directoryEmptyMessage,
  type DirectoryPerson,
  volunteerListReturnUrl,
  volunteerListState,
  volunteerListUrl,
} from "../src/data/volunteer-list";

const defaultRoleOrder = [
  "new",
  "volunteer",
  "medic",
  "operations",
  "team-lead",
  "organizer",
  "developer",
];

test("application list state preserves approval, search and sorting, dropping obsolete pagination", () => {
  const state = applicationListState(
    new URLSearchParams(
      "approval=awaiting&q=Alex+%26+Sam&sort=progress&direction=desc&offset=50",
    ),
  );
  const url = applicationListUrl(state);
  expect(volunteerListReturnUrl(url)).toBe(url);
  expect(
    applicationListState(new URL(url, "https://example.org").searchParams),
  ).toEqual(state);
  expect(applicationListUrl(state)).toBe(
    "/applications?q=Alex+%26+Sam&approval=awaiting&direction=desc",
  );
  expect(applicationListUrl({ ...state, sort: "name", direction: "asc" })).toBe(
    "/applications?q=Alex+%26+Sam&approval=awaiting&sort=name",
  );
  expect(volunteerListReturnUrl("/applications")).toBe("/applications");
  expect(
    volunteerListReturnUrl("/volunteers?q=Alex+%26+Sam&approval=awaiting"),
  ).toBe("/volunteers?q=Alex+%26+Sam");
  const sorted = { ...state, sort: "name", direction: "desc" } as const;
  expect(volunteerListReturnUrl(volunteerListUrl(sorted))).toBe(
    "/volunteers?q=Alex+%26+Sam&sort=name&direction=desc",
  );
  expect(directoryListUrl("applications", sorted)).toBe(
    "/applications?q=Alex+%26+Sam&approval=awaiting&sort=name&direction=desc",
  );
  expect(directoryListUrl("volunteers", state)).toBe(
    "/volunteers?q=Alex+%26+Sam&direction=desc",
  );
  for (const approval of Object.keys(applicationStatuses)) {
    const filtered = applicationListState(
      new URLSearchParams({
        approval,
        q: "Alex & Sam",
        offset: "50",
        sort: "completed",
        direction: "desc",
      }),
    );
    expect(filtered.approval).toEqual([approval]);
    expect(volunteerListReturnUrl(applicationListUrl(filtered))).toBe(
      `/applications?q=Alex+%26+Sam&approval=${approval}&sort=completed&direction=desc`,
    );
  }
  // Several statuses and roles, and a custom role order, round-trip in order.
  const multiple = applicationListState(
    new URLSearchParams(
      "approval=rejected&approval=awaiting&approval=all&role=medic&role=organizer&order=medic,volunteer",
    ),
  );
  expect(multiple.approval).toEqual(["awaiting", "rejected"]);
  expect(multiple.roles).toEqual(["medic"]);
  expect(multiple.roleOrder).toEqual(["medic", "volunteer"]);
  expect(applicationListUrl(multiple)).toBe(
    "/applications?approval=awaiting&approval=rejected&role=medic&order=medic%2Cvolunteer",
  );
  const volunteers = volunteerListState(new URLSearchParams("sort=role"));
  expect(volunteerListUrl(volunteers)).toBe("/volunteers");
  // Partial or repeated orders fall back to the default order.
  expect(
    volunteerListState(new URLSearchParams("order=medic,medic,new,volunteer"))
      .roleOrder,
  ).toEqual(defaultRoleOrder);
  expect(
    volunteerListState(
      new URL(volunteerListUrl(volunteers), "https://example.org").searchParams,
    ),
  ).toEqual(volunteers);
});

test("a custom status order sorts applications and round-trips in the URL", () => {
  const state = applicationListState(
    new URLSearchParams("statusOrder=rejected,awaiting,in-progress,approved"),
  );
  expect(state.statusOrder).toEqual([
    "rejected",
    "awaiting",
    "in-progress",
    "approved",
  ]);
  expect(applicationListUrl(state)).toBe(
    "/applications?statusOrder=rejected%2Cawaiting%2Cin-progress%2Capproved",
  );
  const view = directoryView(
    [
      person("ready", { status: "awaiting" }),
      person("declined", { status: "rejected" }),
    ],
    "applications",
    state,
  );
  expect(view.rows.map(({ id }) => id)).toEqual(["declined", "ready"]);
  // Partial orders fall back to the default, which stays out of the URL.
  const partial = applicationListState(
    new URLSearchParams("statusOrder=rejected,awaiting"),
  );
  expect(partial.statusOrder).toEqual([
    "awaiting",
    "in-progress",
    "rejected",
    "approved",
  ]);
  expect(applicationListUrl(partial)).toBe("/applications");
  // Volunteers have no statuses to order.
  expect(
    directoryListUrl(
      "volunteers",
      volunteerListState(
        new URLSearchParams(
          "statusOrder=rejected,awaiting,in-progress,approved",
        ),
      ),
    ),
  ).toBe("/volunteers");
});

test("list return destinations are restricted and untrusted filter inputs are normalized", () => {
  for (const value of [
    null,
    "https://evil.example/volunteers?q=x",
    "//evil.example",
    "/volunteers/another?q=x",
    "/applications/another?q=x",
    "/applications-other?q=x",
    "/manage/applications?direction=desc",
    "/manage/volunteers?q=Alex",
    "/volunteer/volunteers?q=Alex",
    "/volunteer/events",
  ])
    expect(volunteerListReturnUrl(value)).toBe("/volunteers");
  expect(
    volunteerListReturnUrl(
      "/volunteers?approval=viewed&offset=-50&extra=ignored&sort=unknown&direction=unknown",
    ),
  ).toBe("/volunteers");
  expect(
    volunteerListReturnUrl(
      "/applications?sort=progress&direction=desc&offset=50",
    ),
  ).toBe("/applications?direction=desc");
  expect(applicationListState(new URLSearchParams()).sort).toBe("progress");
  for (const approval of ["unknown", "__proto__", "constructor"])
    expect(
      applicationListState(new URLSearchParams({ approval })).approval,
    ).toEqual([]);
  expect(applicationListState(new URLSearchParams("sort=role")).sort).toBe(
    "role",
  );
  expect(applicationListState(new URLSearchParams("sort=completed")).sort).toBe(
    "completed",
  );
  expect(applicationListState(new URLSearchParams("sort=patrol")).sort).toBe(
    "progress",
  );
  expect(volunteerListState(new URLSearchParams("sort=progress")).sort).toBe(
    "role",
  );
  expect(volunteerListState(new URLSearchParams("sort=patrol")).sort).toBe(
    "role",
  );
  expect(
    volunteerListReturnUrl("/volunteers?sort=patrol&direction=desc&offset=50"),
  ).toBe("/volunteers?direction=desc");
  expect(
    volunteerListState(
      new URLSearchParams({ q: "x".repeat(200), offset: "999999" }),
    ),
  ).toEqual({
    search: "x".repeat(100),
    approval: [],
    roles: [],
    roleOrder: defaultRoleOrder,
    statusOrder: ["awaiting", "in-progress", "rejected", "approved"],
    sort: "role",
    direction: "asc",
  });
});

const person = (
  id: string,
  overrides: Partial<DirectoryPerson> = {},
): DirectoryPerson => ({
  id,
  name: id,
  searchName: id,
  role: "volunteer",
  category: "new-volunteer",
  medicMark: 0,
  status: "awaiting",
  applicationCompletedAt: 0,
  ...overrides,
});

test("a complete 500-person directory can be searched without slicing or mutating its source", () => {
  const people = Array.from({ length: 500 }, (_, i) =>
    person(String(i).padStart(3, "0")),
  );
  const state = applicationListState(new URLSearchParams());
  expect(directoryView(people, "applications", state).rows).toHaveLength(500);
  expect(
    directoryView(people, "applications", { ...state, search: "499" }).rows,
  ).toEqual([people[499]]);
  expect(
    directoryView(people, "applications", {
      ...state,
      direction: "desc",
      sort: "name",
    }).rows[0],
  ).toBe(people[499]);
  expect(people[0].id).toBe("000");
});

test("full-name searches are literal, ASCII-insensitive and count all statuses before filtering", () => {
  const people = [
    person("alex", {
      name: "Alex d.",
      searchName: "Alex d. Alexander Jordan de la Cruz",
      status: "awaiting",
    }),
    person("approved", { searchName: "alex approved", status: "approved" }),
    person("rejected", { searchName: "alex rejected", status: "rejected" }),
    person("pending", {
      searchName: "alex in progress",
      status: "in-progress",
    }),
  ];
  const state = applicationListState(
    new URLSearchParams("approval=awaiting&q=ALEX"),
  );
  expect(directoryView(people, "applications", state)).toMatchObject({
    rows: [people[0]],
    allApplicantsCount: 4,
    awaitingApprovalCount: 1,
    approvedCount: 1,
    rejectedCount: 1,
    inProgressCount: 1,
  });
  expect(
    directoryView(people, "applications", {
      ...state,
      search: "JORDAN DE LA CRUZ",
    }).rows,
  ).toEqual([people[0]]);
  for (const search of [".*", "%", "_"])
    expect(
      directoryView(people, "applications", { ...state, search }).rows,
    ).toEqual([]);
  expect(
    directoryView([person("Élodie")], "applications", {
      ...state,
      search: "élodie",
    }).rows,
  ).toEqual([]);
});

test("the Medic filter and its count include every Medic badge, whatever their other role", () => {
  const medic = { category: "medic", medicMark: 1 } as const;
  const people = [
    person("medic", medic),
    person("new-medic", { medicMark: 1 }),
    person("organizer-medic", { ...medic, role: "organizer" }),
    person("developer-medic", {
      ...medic,
      role: "organizer",
      developerLabel: 1,
    }),
    person("organizer", { category: "outreach-volunteer", role: "organizer" }),
    person("outreach", { category: "outreach-volunteer" }),
  ];
  const view = (query: string) =>
    directoryView(
      people,
      "volunteers",
      volunteerListState(new URLSearchParams(query)),
    );
  const ids = (query: string) => view(query).rows.map(({ id }) => id);
  // Sorting still groups people by one role each.
  expect(ids("role=medic")).toEqual([
    "new-medic",
    "medic",
    "organizer-medic",
    "developer-medic",
  ]);
  expect(view("").roleCounts).toEqual({
    new: 1,
    volunteer: 1,
    medic: 4,
    organizer: 2,
    developer: 1,
    "team-lead": 0,
    operations: 0,
  });
  expect(ids("role=organizer")).toEqual(["organizer", "organizer-medic"]);
  // Someone who matches two chosen roles is listed once.
  expect(ids("role=medic&role=organizer")).toEqual([
    "new-medic",
    "medic",
    "organizer",
    "organizer-medic",
    "developer-medic",
  ]);
  // Medics who are also organizers count in search results too.
  expect(view("q=organizer").roleCounts.medic).toBe(1);
});

test("application sorting preserves status precedence, latest completions, null dates and stable name/id ties", () => {
  const people = [
    person("b", { name: "ALPHA", applicationCompletedAt: 1 }),
    person("a", { name: "alpha", applicationCompletedAt: 1 }),
    person("newest", { applicationCompletedAt: 2 }),
    person("pending", { status: "in-progress", applicationCompletedAt: null }),
    person("rejected", { status: "rejected", applicationCompletedAt: 3 }),
    person("approved", { status: "approved", applicationCompletedAt: 4 }),
  ];
  const state = applicationListState(new URLSearchParams());
  const ids = (
    sort: typeof state.sort,
    direction: typeof state.direction = "asc",
  ) =>
    directoryView(people, "applications", {
      ...state,
      sort,
      direction,
    }).rows.map(({ id }) => id);
  expect(ids("progress")).toEqual([
    "newest",
    "a",
    "b",
    "pending",
    "rejected",
    "approved",
  ]);
  expect(ids("progress", "desc")).toEqual([
    "approved",
    "rejected",
    "pending",
    "newest",
    "a",
    "b",
  ]);
  expect(ids("completed")).toEqual([
    "pending",
    "a",
    "b",
    "newest",
    "rejected",
    "approved",
  ]);
  expect(ids("completed", "desc")).toEqual([
    "approved",
    "rejected",
    "newest",
    "a",
    "b",
    "pending",
  ]);
});

test("empty messages describe search and status, never removed pagination", () => {
  const state = applicationListState(new URLSearchParams("approval=awaiting"));
  expect(directoryEmptyMessage("applications", state)).toBe(
    "No applications are ready for review.",
  );
  expect(
    directoryEmptyMessage("applications", { ...state, search: "missing" }),
  ).toBe("No applications ready for review match your search.");
  expect(
    directoryEmptyMessage(
      "volunteers",
      volunteerListState(new URLSearchParams()),
    ),
  ).toBe("No approved volunteers yet.");
});

test("profile return links keep audit log filters and pages", () => {
  const url =
    "/audit-log?user=abc&action=event%3Acancelled&before=%7B%22createdAt%22%3A5%2C%22kind%22%3A%22event%22%2C%22id%22%3A%22x%22%7D";
  expect(volunteerListReturnUrl(url)).toBe(url);
  expect(volunteerListReturnUrl("/audit-log?action=unknown&extra=1")).toBe(
    "/audit-log",
  );
});

test("the result count names the directory and how much of it is shown", () => {
  expect(directoryCountLabel("volunteers", 8, 8)).toBe("Showing 8 volunteers");
  expect(directoryCountLabel("volunteers", 2, 8)).toBe(
    "Showing 2 of 8 volunteers",
  );
  expect(directoryCountLabel("applications", 1, 1)).toBe(
    "Showing 1 application",
  );
  expect(directoryCountLabel("applications", 0, 1)).toBe(
    "Showing 0 of 1 application",
  );
});

test("developer labels distinguish organizers without changing application categories", () => {
  const p = {
    role: "organizer",
    developerLabel: 1,
    medicMark: 0,
    category: "outreach-volunteer",
  } as const;
  expect(directoryRole(p, "volunteers")).toBe("developer");
  expect(directoryRole(p, "applications")).toBe("volunteer");
  expect(directoryRole({ ...p, role: "volunteer" }, "volunteers")).toBe(
    "volunteer",
  );
});
