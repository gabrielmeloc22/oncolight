import { useState } from "react";
import { Link } from "react-router";
import { seedDemoData } from "../../dev/seed.js";
import { useRecord } from "../../engine-context.js";

// Gated by App.tsx on import.meta.env.DEV, not here.
// Nothing runs on mount — seeding is a deliberate action.
export function DevSeed() {
  const record = useRecord();
  const [status, setStatus] = useState<"idle" | "seeding" | "done">("idle");

  async function run() {
    setStatus("seeding");
    await seedDemoData(record);
    setStatus("done");
  }

  return (
    <div className="space-y-4 p-6">
      <h1 className="font-display text-2xl">Dados de demonstração</h1>
      <p className="text-sm text-text-muted">
        Cria pacientes fictícios — todo nome vem marcado "Demonstração" — para visualizar as telas
        do aplicativo. Disponível apenas em desenvolvimento.
      </p>
      <button
        type="button"
        onClick={run}
        disabled={status !== "idle"}
        className="h-12 w-full rounded-xl bg-brand-500 font-medium text-white disabled:opacity-60"
      >
        {status === "idle" && "Semear dados de demonstração"}
        {status === "seeding" && "Semeando..."}
        {status === "done" && "Concluído"}
      </button>
      {status === "done" && (
        <Link to="/patients" className="block text-center text-sm text-brand-600">
          Ver pacientes
        </Link>
      )}
    </div>
  );
}
