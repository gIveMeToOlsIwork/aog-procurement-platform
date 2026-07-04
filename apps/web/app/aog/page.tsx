import Link from "next/link";
import { prisma } from "@/lib/db";
import { groundedFor, isUrgent, statusClass } from "@/lib/aog";
import { requireUser } from "@/lib/auth";
import { AOG_STATUSES, PRIORITIES, type AogStatus, type Priority } from "@/lib/domain";

export const dynamic = "force-dynamic";

export default async function AogEvents({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; priority?: string }>;
}) {
  // Real access control — middleware only checks cookie presence (see lib/auth.ts).
  await requireUser();
  const events = await prisma.aogEvent.findMany({
    orderBy: { declaredAt: "desc" },
    include: {
      aircraft: true,
      base: true,
      requisitions: { include: { part: true } },
    },
  });

  // URL-driven search/filter — stays a server component (bookmarkable, no client
  // JS), filtering the already-loaded events in memory. status/priority are
  // coerced against the allowed sets, so a hostile ?status= is simply ignored.
  const params = await searchParams;
  const q = (params.q ?? "").trim().toLowerCase();
  const statusFilter =
    params.status && AOG_STATUSES.includes(params.status as AogStatus) ? params.status : "";
  const priorityFilter =
    params.priority && PRIORITIES.includes(params.priority as Priority) ? params.priority : "";
  const filtersActive = Boolean(q || statusFilter || priorityFilter);

  const filtered = events.filter((e) => {
    if (statusFilter && e.status !== statusFilter) return false;
    if (priorityFilter && e.priority !== priorityFilter) return false;
    if (q) {
      const hay = [
        e.aircraft.tailNumber,
        e.aircraft.type,
        e.base.name,
        e.base.code,
        ...e.requisitions.map((r) => r.part.partNumber),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const open = filtered.filter((e) => e.status !== "RESOLVED" && e.status !== "CANCELLED");
  const closed = filtered.filter((e) => e.status === "RESOLVED" || e.status === "CANCELLED");

  return (
    <>
      <div className="row between">
        <h2 style={{ margin: 0 }}>AOG events</h2>
        <Link href="/aog/new">
          <button>+ Declare AOG</button>
        </Link>
      </div>

      <form
        method="get"
        action="/aog"
        className="card"
        style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end", marginTop: 14 }}
      >
        <div style={{ flex: "1 1 220px" }}>
          <label htmlFor="q" className="stat-label">Search</label>
          <input id="q" name="q" type="search" placeholder="tail, base, or part…" defaultValue={params.q ?? ""} />
        </div>
        <div>
          <label htmlFor="status" className="stat-label">Status</label>
          <select id="status" name="status" defaultValue={statusFilter}>
            <option value="">All</option>
            {AOG_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="priority" className="stat-label">Priority</label>
          <select id="priority" name="priority" defaultValue={priorityFilter}>
            <option value="">All</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <button type="submit">Filter</button>
        {filtersActive && (
          <Link href="/aog" className="small">
            Clear
          </Link>
        )}
      </form>

      {filtersActive && (
        <p className="small muted" style={{ marginTop: 8 }}>
          {filtered.length} of {events.length} events match.
        </p>
      )}

      {open.length === 0 ? (
        <div className="card muted">
          {filtersActive
            ? "No active AOG events match your filters."
            : "No active AOG events. Declare one to start the flow."}
        </div>
      ) : (
        <div className="grid wide">
          {open.map((e) => {
            const req = e.requisitions[0];
            return (
              <Link key={e.id} href={`/aog/${e.id}`} className="card">
                <div className="row between">
                  <strong>
                    {e.aircraft.tailNumber} · {e.aircraft.type}
                  </strong>
                  <span className={`badge ${statusClass(e.status)}${isUrgent(e.status) ? " pulse" : ""}`}>
                    {e.status}
                  </span>
                </div>
                <div className="small muted" style={{ marginTop: 6 }}>
                  {e.base.name}
                  {e.base.isRural ? " (rural)" : ""}
                  {req ? ` · needs ${req.quantity}× ${req.part.partNumber}` : ""}
                  {` · grounded ${groundedFor(e.declaredAt, e.resolvedAt)}`}
                  {e.melReference ? ` · MEL ${e.melReference}` : ""}
                </div>
              </Link>
            );
          })}
        </div>
      )}

      {closed.length > 0 && (
        <>
          <h2>Resolved &amp; closed ({closed.length})</h2>
          <div className="card" style={{ padding: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>Aircraft</th>
                  <th>Base</th>
                  <th>Part</th>
                  <th>Down time</th>
                  <th>Resolved</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {closed.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <Link href={`/aog/${e.id}`}>
                        <strong>{e.aircraft.tailNumber}</strong>
                      </Link>
                    </td>
                    <td className="small">{e.base.name}</td>
                    <td className="small">{e.requisitions[0]?.part.partNumber ?? "—"}</td>
                    <td className="small">
                      {e.resolvedAt ? groundedFor(e.declaredAt, e.resolvedAt) : "—"}
                    </td>
                    <td className="small muted">
                      {e.resolvedAt ? e.resolvedAt.toLocaleDateString() : "—"}
                    </td>
                    <td>
                      <span className={`badge ${statusClass(e.status)}`}>{e.status}</span>
                    </td>
                    <td>
                      <Link href={`/aog/${e.id}`} className="small">
                        View →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
