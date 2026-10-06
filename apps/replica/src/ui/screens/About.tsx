// Keep in step with apps/replica/package.json's "version" field — there is no build-time wiring between the two yet.
const APP_VERSION = "0.0.0";

export function About() {
  return (
    <div className="p-4">
      <header className="mb-4">
        <h1 className="font-display text-2xl">Sobre o OncoLight</h1>
        <p className="text-sm text-text-muted">Versão {APP_VERSION}</p>
      </header>

      <section className="mb-3 rounded-card border border-border bg-surface p-4">
        <h2 className="mb-2 text-sm text-text-muted">Objetivo</h2>
        <p className="text-sm text-text">
          Ferramenta clínica para acompanhar a fotobiomodulação (laserterapia) no manejo da mucosite
          oral em pacientes pediátricos oncológicos. Registre pacientes, sessões e evolução, e
          acesse conteúdos de educação em saúde.
        </p>
      </section>

      <section className="mb-3 rounded-card border border-border bg-surface p-4">
        <h2 className="mb-2 text-sm text-text-muted">Público-alvo</h2>
        <p className="text-sm text-text"></p>
      </section>

      <section className="mb-3 rounded-card border border-border bg-surface p-4">
        <h2 className="mb-2 text-sm text-text-muted">Equipe</h2>
        <p className="text-sm text-text"></p>
      </section>

      <section className="rounded-card border border-border bg-surface p-4">
        <h2 className="mb-2 text-sm text-text-muted">Privacidade</h2>
        <p className="text-sm text-text">
          Os dados deste aparelho são cifrados antes de sair. O mediador guarda e repassa o que
          recebe sem conseguir ler: nem conteúdo clínico, nem nome de paciente, nem quem registrou.
          A chave que abre esses registros fica nos aparelhos da equipe e nunca é enviada ao
          servidor.
        </p>
      </section>
    </div>
  );
}
