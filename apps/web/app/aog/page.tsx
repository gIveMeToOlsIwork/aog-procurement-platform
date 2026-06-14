import Link from "next/link";
import { prisma } from "@/lib/db";
import { groundedFor, isUrgent, statusClass } from "@/lib/aog";
import { requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function AogEvents() {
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

  const open = events.filter((e) => e.status !== "RESOLVED" && e.status !== "CANCELLED");
  const closed = events.filter((e) => e.status === "RESOLVED" || e.status === "CANCELLED");

  return (
    <>
      <div className="row between">
        <h2 style={{ margin: 0 }}>AOG events</h2>
        <Link href="/aog/new">
          <button>+ Declare AOG</button>
        </Link>
      </div>

      {open.length === 0 ? (
        <div className="card muted">No active AOG events. Declare one to start the flow.</div>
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
          <h2>Resolved</h2>
          <div className="card">
            <table>
              <thead>
                <tr>
                  <th>Aircraft</th>
                  <th>Base</th>
                  <th>Part</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {closed.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <Link href={`/aog/${e.id}`}>{e.aircraft.tailNumber}</Link>
                    </td>
                    <td>{e.base.name}</td>
                    <td>{e.requisitions[0]?.part.partNumber ?? "—"}</td>
                    <td>
                      <span className={`badge ${statusClass(e.status)}`}>{e.status}</span>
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
