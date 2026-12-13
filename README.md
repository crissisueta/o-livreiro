# O Livreiro

Livraria de livros usados com site público estático, API executada no runtime
Cloudflare Workers por meio de Pages Functions, banco Cloudflare D1 e painel de
gestão privado executado localmente.

## Arquitetura

```text
Navegador público ── Cloudflare Pages (docs/) ── Pages Functions /api/* ── D1
Painel local Flask ────────────────────────────┘
GitHub: código-fonte, Actions de deploy e histórico de alterações
```

As Pages Functions usam o runtime Workers e atendem a API no mesmo domínio do
site. O token administrativo existe somente no ambiente da Function e no
servidor Flask local; nunca é enviado ao navegador público ou ao JavaScript do
painel. Dados pessoais ficam em tabelas D1 privadas e não são incluídos nas
respostas públicas, exceto o status e a expiração consultáveis por um ID de
reserva aleatório.

## Estrutura

- `docs/` — site público, configuração de contato e identidade visual
- `functions/api/[[path]].ts` — API pública e rotas administrativas protegidas
- `migrations/` — schema D1 e catálogo demonstrativo com 10 livros
- `admin/` — painel Flask local e proxy servidor-a-servidor para a API
- `.github/workflows/deploy-cloudflare.yml` — testes e deploy Pages a partir do GitHub
- `tests/` — testes automatizados para validação, privacidade, SQL e CORS
- `wrangler.jsonc` — configuração de Pages Functions, binding D1 e variáveis

## Requisitos

- Node.js 22 ou superior e npm
- Python 3.10 ou superior
- Conta Cloudflare (D1 e Pages Functions podem começar no plano Free)
- Para deploy automático: repositório GitHub e token Cloudflare limitado a Pages

## Rodar localmente

### 1. Instalar dependências e preparar os segredos locais

```bash
npm ci
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .dev.vars.example .dev.vars
cp .env.example .env
```

Gere um segredo local e use o mesmo valor para `ADMIN_TOKEN` em `.dev.vars` e
`CLOUDFLARE_ADMIN_TOKEN` em `.env`. Preencha também `ADMIN_PASSWORD` e
`FLASK_SECRET_KEY` no `.env`. Esses arquivos são ignorados pelo Git. Para gerar
valores aleatórios:

```bash
openssl rand -hex 32
```

### 2. Aplicar as migrações locais

```bash
npm run db:migrate:local
```

### 3. Iniciar a API/site e o painel

Em um terminal:

```bash
npm run dev
```

Em outro terminal, com o ambiente virtual ativado:

```bash
python admin/app.py
```

- Site e API local: <http://127.0.0.1:8788>
- Painel administrativo local: <http://127.0.0.1:5000>

O painel vincula-se a `127.0.0.1` por padrão. Para autenticar, use a senha
`ADMIN_PASSWORD` definida em `.env`.

## API

Rotas públicas:

| Método | Rota | Uso |
|---|---|---|
| `GET` | `/api/books?q=&category=&sort=` | Catálogo, busca, categoria e ordenação |
| `GET` | `/api/books/:id` | Detalhes e disponibilidade |
| `GET` | `/api/categories` | Categorias |
| `POST` | `/api/reservations` | Solicitar reserva pendente |
| `GET` | `/api/reservations/:id` | Consultar somente status e expiração |
| `POST` | `/api/wishlist` | Criar pedido/lista de interesse |

Rotas administrativas em `/api/admin/*` requerem `Authorization: Bearer <ADMIN_TOKEN>`.
O painel Flask encaminha essas chamadas sem transmitir o token ao navegador.
Incluem dashboard, CRUD de livros, gestão de reservas e lista de desejos.

Reservas pendentes expiram após 48 horas. Uma reserva em andamento bloqueia
outra para o mesmo exemplar. O envio retorna apenas um recibo com ID e status
`pending`; não representa confirmação da livraria.

## Criar recursos Cloudflare e publicar

### 1. Autenticar e criar o banco D1

```bash
npx wrangler login
npx wrangler whoami
npm run db:create
```

Copie o `database_id` retornado e substitua
`REPLACE_WITH_D1_DATABASE_ID` em `wrangler.jsonc`. O valor precisa ser o ID real
para operações remotas.

### 2. Criar o projeto Pages e migrar o banco remoto

```bash
npx wrangler pages project create o-livreiro --production-branch main
npm run db:migrate:remote
```

O binding `DB` e as migrations já estão declarados no Wrangler. A migração
`0002_seed_catalogue.sql` cria categorias e dez livros de demonstração; edite o
acervo depois pelo painel administrativo.

### 3. Definir o segredo administrativo remoto

Gere um token exclusivo para o ambiente de produção:

```bash
openssl rand -hex 32
npx wrangler pages secret put ADMIN_TOKEN --project-name=o-livreiro
```

Cole o token no prompt seguro do Wrangler. Não o salve em `docs/config.js`,
variáveis públicas, Issues ou no repositório. Para usar o painel local contra
produção, configure o mesmo valor como `CLOUDFLARE_ADMIN_TOKEN` no `.env` local
e ajuste `CLOUDFLARE_API_URL` para `https://<seu-projeto>.pages.dev`.

### 4. Publicar

```bash
npm test
npm run typecheck
npm run deploy
```

Para deploy automático pelo GitHub, adicione em **Settings > Secrets and
variables > Actions**:

- `CLOUDFLARE_API_TOKEN` — token com permissão mínima **Cloudflare Pages: Edit**
- `CLOUDFLARE_ACCOUNT_ID` — ID da conta Cloudflare

O workflow publica `docs/` e suas Pages Functions após testes. D1 deve estar
criado, com o ID real no `wrangler.jsonc`, e com migrations remotas aplicadas
antes do primeiro deploy. O segredo `ADMIN_TOKEN` é configurado uma vez no
Cloudflare e permanece no ambiente de produção entre deploys.

## Domínio próprio e CORS

No painel Cloudflare, abra **Workers & Pages > o-livreiro > Custom domains** e
adicione o domínio. Para domínio próprio, a zona DNS precisa estar ativa na
Cloudflare; siga a configuração de DNS indicada pelo painel. A API fica no
mesmo domínio do site, sem proxy externo ou credencial no cliente. `API_BASE_URL`
em `docs/config.js` permanece vazio por padrão.

As chamadas same-origin são aceitas. Se futuramente separar a API do domínio
Pages, defina `ALLOWED_ORIGINS` no ambiente Pages para listar exatamente as
origens dos clientes permitidos e configure `API_BASE_URL`; não use wildcard
com credenciais administrativas.

## Imagens e contato

Capas são URLs HTTPS (ou assets versionados em `docs/images/`). O painel permite
editar a URL sem commits ou uploads ao GitHub. Não há binding R2 configurado:
usar R2 exige criar o bucket e adicionar o binding, portanto a alternativa
funcional atual é hospedar as capas em URLs externas HTTPS. O arquivo
`docs/data/store.json` contém apenas dados públicos de contato da livraria.

## Segurança e operação

- D1 guarda reservas e wishlist; essas rotas privadas não têm leitura pública.
- A reserva pública usa UUID imprevisível e retorna apenas status/expiração.
- Consultas usam prepared statements; campos, tamanhos e URLs de capa são validados.
- CORS permite same-origin e origens explicitamente configuradas.
- Envios públicos têm limite de tentativas por IP e endpoint.
- O painel requer senha local, sessão `HttpOnly`/`SameSite=Strict`, proteção CSRF
  e encaminha a autenticação de administração somente no servidor.
- O painel do proprietário acessa PII porque é necessário para contato; mantenha
  `.env` privado e não exponha a porta local à rede.
- Faça backup periódico do D1 pelo painel/CLI Cloudflare; o GitHub contém somente
  código e dados de demonstração públicos.

## Verificações

```bash
npm test
npm run typecheck
python3 -m py_compile admin/app.py
```
