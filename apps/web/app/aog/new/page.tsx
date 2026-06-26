import Link from "next/link";
import { prisma } from "@/lib/db";
import { declareAog } from "@/app/actions";
import { PRIORITIES } from "@/lib/domain";
import { requireUser } from "@/lib/auth";
import { SubmitButton } from "@/components/SubmitButton";

export const dynamic = "force-dynamic";

export default async function NewAogPage() {
  // Real access control — middleware only checks cookie presence (see lib/auth.ts).
  await requireUser();
  const [aircraft, parts] = await Promise.all([
    prisma.aircraft.findMany({ include: { base: true }, orderBy: { tailNumber: "asc" } }),
    prisma.part.findMany({ orderBy: { partNumber: "asc" } }),
  ]);

  return (
    <>
      <p className="small">
        <Link href="/aog">← AOG events</Link>
      </p>
      <h2>Declare AOG event</h2>
      <p className="muted small" style={{ marginTop: 4 }}>
        Declaring opens an AOG event for the grounded aircraft and raises a requisition for the
        required part — sourcing, approval and dispatch then continue from the event page.
      </p>
      <div className="card">
        <form action={declareAog}>
          <label htmlFor="aircraftId">Aircraft (grounded)</label>
          <select id="aircraftId" name="aircraftId" required>
            {aircraft.map((a) => (
              <option key={a.id} value={a.id}>
                {a.tailNumber} · {a.type} — {a.base.name}
              </option>
            ))}
          </select>

          <label htmlFor="partId">Required part</label>
          <select id="partId" name="partId" required>
            {parts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.partNumber} — {p.description}
              </option>
            ))}
          </select>

          <div className="row">
            <div style={{ flex: 1 }}>
              <label htmlFor="quantity">Quantity</label>
              <input id="quantity" name="quantity" type="number" min={1} defaultValue={1} />
            </div>
            <div style={{ flex: 1 }}>
              <label htmlFor="priority">Priority</label>
              <select id="priority" name="priority" defaultValue="AOG">
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label htmlFor="melReference">MEL reference (optional)</label>
          <input id="melReference" name="melReference" placeholder="e.g. MEL 29-10-1" />

          <div style={{ marginTop: 16 }}>
            <SubmitButton pendingLabel="Declaring…">Declare AOG</SubmitButton>
          </div>
        </form>
      </div>
    </>
  );
}
