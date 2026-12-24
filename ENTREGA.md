# Entrega e implantação do OncoLight

Documento de transferência para a equipe que vai hospedar e manter o sistema. Pressupõe
familiaridade com linha de comando e Docker, e nada além disso.

## 1. O que está sendo entregue

- O código completo, em um repositório, com os arquivos de construção dos dois contêineres.
- `compose.yaml`, que sobe o sistema inteiro em um único host.
- Este documento.

Não há serviço mantido por terceiros. Tudo roda no servidor da instituição, inclusive dentro
da rede interna.

## 2. O que é preciso

- Um host Linux com Docker e Docker Compose.
- Um nome de domínio e um certificado TLS, ou um proxy reverso que já os tenha. **Isto não é
  opcional** (ver a seção 4).
- Disco para o volume de dados. A projeção de uso é de cerca de 20 MB de registro por ano e
  cerca de 1,6 GB de fotografias por ano, para uma unidade com 60 pacientes ativos e 20 sessões
  por paciente ao ano. Reserve com folga: as fotografias são o que cresce.

## 3. Subir o sistema

Na raiz do repositório:

```
docker compose up --build -d
```

Isso constrói e sobe dois contêineres:

- `mediador`, o servidor de retransmissão, com os dados em um volume Docker chamado
  `oncolight-data`;
- `replica`, um Caddy que serve a aplicação e encaminha ao mediador as rotas do servidor.

A aplicação responde em `http://localhost:8080`. Como o mediador responde na mesma origem,
não há configuração de origem cruzada a fazer.

Confirme que subiu:

```
curl -s http://localhost:8080/health
```

A resposta esperada é `{"status":"ok"}`.

## 4. TLS não é opcional

A aplicação cifra os dados no próprio aparelho usando a API de criptografia do navegador, e
os navegadores só a disponibilizam em contexto seguro: `https://` ou `localhost`. Servida por
`http://` em um endereço de rede, a aplicação abre mas não consegue cifrar nada, e a tela de
entrada avisa que não é possível continuar.

Na prática, isso significa publicar o `:8080` atrás de um proxy com certificado, ou dar um
certificado ao próprio Caddy. É o único ponto da implantação em que um erro deixa o sistema
inutilizável de forma não óbvia.

## 5. Variáveis de ambiente

O `compose.yaml` já define o necessário. A lista existe para quem precisar sair dele.

| Variável | Onde | Padrão | Para que serve |
| --- | --- | --- | --- |
| `ONCOLIGHT_PORT` | mediador | `3000` | Porta em que o mediador escuta. O compose usa `8080`. |
| `ONCOLIGHT_DB_PATH` | mediador | `/data/oncolight.db` | Arquivo SQLite do registro. As fotografias ficam em `blobs/`, ao lado dele. |
| `ONCOLIGHT_ALLOWED_ORIGIN` | mediador | `http://localhost:5173` | Única origem aceita em requisições de origem cruzada. Irrelevante no compose, onde tudo responde na mesma origem. |
| `ONCOLIGHT_REOPEN_SIGNUP` | mediador | não definida | `1` abre o cadastro de aparelhos sem limite. Ver a seção 7. |
| `VITE_MEDIADOR_URL` | construção da réplica | não definida | Endereço do mediador. Deixada vazia de propósito no contêiner: a aplicação usa a própria origem. |

## 6. Primeiro acesso

1. Abra a aplicação no aparelho que será o primeiro da equipe.
2. Toque em **Primeiro acesso** e crie uma senha de no mínimo 12 caracteres.

Essa senha abre o cofre daquele aparelho. Ela não vai para o servidor, não tem recuperação e
não existe quem possa redefini-la. Um aparelho cujo dono esqueceu a senha é readmitido como se
fosse novo, pela seção 7, e o que ele ainda não tinha enviado se perde.

O primeiro cadastro é livre; do segundo em diante o mediador recusa, e a entrada passa a ser
por admissão.

## 7. Admitir os demais aparelhos

No aparelho já cadastrado, em **Sincronização → Adicionar aparelho**, aparece um código QR.
No aparelho novo, **Já usa o OncoLight em outro aparelho? → Entrar com código**, apontando a
câmera para o código.

O código carrega a chave do registro da equipe. Quem o lê passa a ver o registro inteiro, e é
por isso que ele vale dez minutos, serve uma única vez e precisa ser mostrado pessoalmente.
Não o envie por mensagem nem o deixe à vista.

Para um mutirão de cadastro, existe `ONCOLIGHT_REOPEN_SIGNUP=1`, que remove o limite de
cadastro enquanto o servidor estiver no ar com ela. Use com cuidado: enquanto está ligada,
qualquer aparelho que alcance o servidor se cadastra sozinho. Desligue e reinicie o mediador
assim que os aparelhos pretendidos tiverem entrado, e confira a lista em **Aparelhos**.

## 8. Backup

Todo o estado do servidor está em um diretório: o arquivo SQLite e a pasta `blobs/` ao lado
dele, ambos no volume `oncolight-data`. Copiar esse diretório copia o sistema inteiro.

```
docker compose stop mediador
docker run --rm -v oncolight-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/oncolight-$(date +%F).tar.gz -C /data .
docker compose start mediador
```

Parar o mediador antes de copiar evita uma cópia do SQLite no meio de uma escrita. A restauração
é o caminho inverso, com o mediador parado:

```
docker run --rm -v oncolight-data:/data -v "$PWD":/backup alpine \
  sh -c "rm -rf /data/* && tar xzf /backup/oncolight-AAAA-MM-DD.tar.gz -C /data"
```

O backup é do servidor. Cada aparelho guarda a sua própria cópia do registro, então a perda do
servidor não apaga o que a equipe tem em mãos; o que se perde é o ponto de encontro entre eles.

## 9. Atualizar

```
git pull
docker compose up --build -d
```

O volume de dados não é tocado. A aplicação instalada nos aparelhos se atualiza sozinha na
próxima vez que abrir com rede.

## 10. Retirar o acesso de um aparelho

Pela própria aplicação, em **Aparelhos**, a partir de qualquer aparelho ainda autorizado. A
retirada não depende da colaboração do aparelho retirado: o mediador passa a recusá-lo e, na
primeira tentativa de sincronizar, ele apaga o que guardava. O que ele ainda não tinha enviado
se perde, e a confirmação diz isso antes.

## 11. Limites que valem conhecer

- **Um mediador só.** O registro é um arquivo SQLite em um volume. Uma segunda instância
  receberia um volume vazio e um registro que nunca se encontra com o primeiro.
- **Lote de no máximo 8 MB** por requisição de envio. Acima disso o servidor responde 413.
- **Sem sincronização seletiva.** Cada aparelho recebe o registro inteiro da equipe, porque o
  servidor não consegue ver a qual paciente uma operação pertence.
- **Fotografias sob demanda.** Abrir pela primeira vez uma fotografia registrada em outro
  aparelho exige rede naquele momento.

## 12. Verificação depois de implantar

1. `curl -s https://SEU-DOMINIO/health` responde `{"status":"ok"}`.
2. A aplicação abre pelo domínio e permite criar a senha do primeiro acesso.
3. Um segundo aparelho entra pelo código QR e enxerga o paciente cadastrado no primeiro.
4. Com um dos aparelhos em modo avião, uma sessão é registrada; ao voltar a rede, a tela de
   sincronização mostra que saiu.
5. Uma fotografia registrada em um aparelho abre no outro.
6. Retirar o acesso de um aparelho de teste, pela tela **Aparelhos**, o derruba na
   sincronização seguinte.

## 13. Quando algo não funciona

| Sintoma | Causa provável |
| --- | --- |
| A tela de entrada diz para abrir por https | A aplicação está sendo servida por `http://` em um endereço que não é `localhost`. Ver a seção 4. |
| O segundo aparelho não consegue se cadastrar | O cadastro livre já foi usado. Entre pelo código QR da seção 7. |
| O código QR é recusado | Passou dos dez minutos ou já foi usado. Gere outro. |
| A sincronização diz que operações recebidas não puderam ser lidas | O aparelho entrou com uma chave de equipe diferente, normalmente por ter feito "Primeiro acesso" em vez de entrar pelo código. Readmita o aparelho pelo código. |
| As fotografias não aparecem em outro aparelho | Verifique se as rotas `/blobs/...` chegam ao mediador, e não ao servidor de arquivos estáticos. |
| O servidor não sobe | Veja `docker compose logs mediador`. O caminho de `ONCOLIGHT_DB_PATH` precisa existir dentro do contêiner. |
