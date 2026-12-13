# O Livreiro

Livraria de livros usados com site público no Cloudflare Pages, API em Pages
Functions/Workers, banco D1 e painel administrativo acessível no navegador em
`/admin/`.

## Arquitetura

```text
Clientes ── Cloudflare Pages (docs/) ── Pages Functions ── Cloudflare D1
                                      ├── /api/* (API pública e administração)
                                      └── /admin/* (login, sessão e proxy privado)
GitHub: código-fonte, testes e workflow de deploy
```

O painel web autentica com uma senha administrativa. A Function valida uma
sessão assinada, revogável e guardada no D1, aplica limite de tentativas e
encaminha as operações administrativas para a API existente no servidor. O
token `ADMIN_TOKEN` nunca é enviado ao navegador. Cookies de sessão usam
`HttpOnly`, `SameSite=Strict`, `Secure` em HTTPS e expiram após oito horas.
Escritas também exigem token CSRF e origem same-origin. O login limita a cinco
tentativas por IP por minuto.

O antigo painel Flask em `admin/` continua disponível como ferramenta local
opcional; não é necessário para operar o novo painel online.

## Estrutura

- `docs/` — storefront estático, identidade visual e painel web em `docs/admin/`
- `functions/api/[[path]].ts` — API pública, API administrativa e acesso D1
- `functions/admin/[[path]].ts` — login, rate limiting, sessões e proxy do painel
- `migrations/` — schema, catálogo demonstrativo e sessões de administração
- `tests/` — testes da API e testes end-to-end em Pages + D1 local isolado
- `.github/workflows/deploy-cloudflare.yml` — testes e deploy Pages/Functions
- `wrangler.jsonc` — configuração Pages, binding D1 e migrations
- `admin/` — aplicação Flask local opcional, mantida para compatibilidade

## Requisitos

- Node.js 22 ou superior e npm
- Conta Cloudflare com Cloudflare Pages e D1
- Python 3.10+ apenas se quiser executar o painel Flask legado

## Desenvolvimento local

```bash
npm ci
cp .dev.vars.example .dev.vars
```

Edite `.dev.vars` com valores locais exclusivos:

- `ADMIN_TOKEN`: token interno da API; gere com `openssl rand -hex 32`
- `ADMIN_PASSWORD`: senha de desenvolvimento com pelo menos 12 caracteres
- `ADMIN_SESSION_SECRET`: chave de sessão independente, gerada com `openssl rand -hex 32`

Não reutilize credenciais de produção. `.dev.vars` é ignorado pelo Git.

Inicialize o D1 local e inicie o site/API:

```bash
npm run db:migrate:local
npm run dev
```

- Storefront: <http://127.0.0.1:8788>
- Painel: <http://127.0.0.1:8788/admin/>
- Login do painel: redireciona para `/admin/login`

Para executar também o painel Flask opcional, instale `requirements.txt`,
configure `.env` com suas credenciais locais e rode `python admin/app.py`. Ele
fica vinculado a `127.0.0.1:5000`.

## Painel administrativo online

Em `/admin/`, o proprietário pode:

- pesquisar e filtrar o inventário e adicionar, editar, excluir ou atualizar
  disponibilidade de livros;
- ver reservas e aprovar, rejeitar, cancelar ou concluir conforme o estado;
- ver, atualizar o estado ou remover pedidos da lista de desejos;
- consultar informações de contato somente depois de autenticado.

O painel é responsivo. Capas são gerenciadas por URL HTTPS; upload de arquivos
e bucket R2 não estão configurados. Todas as operações com dados de clientes
passam pela Function autenticada e não são incluídas nas respostas públicas.

## API

Rotas públicas:

| Método | Rota | Uso |
|---|---|---|
| `GET` | `/api/books?q=&category=&sort=` | Catálogo, busca, filtros e ordenação |
| `GET` | `/api/books/:id` | Detalhes de livro |
| `GET` | `/api/categories` | Categorias |
| `POST` | `/api/reservations` | Solicitar reserva pendente |
| `GET` | `/api/reservations/:id` | Consultar somente ID, estado e expiração |
| `POST` | `/api/wishlist` | Enviar pedido de interesse |

As rotas de gestão ficam sob `/admin/api/*`. O navegador usa uma sessão
HttpOnly/CSRF; o Worker valida essa sessão e encaminha a solicitação com
`ADMIN_TOKEN` apenas no servidor. A API ainda exige autenticação bearer nas
rotas internas `/api/admin/*`.

Reservas pendentes expiram após 48 horas. Uma reserva ativa impede uma segunda
reserva do mesmo exemplar. A solicitação retorna somente um recibo não
identificador de cliente; a confirmação depende da aprovação do proprietário.

## Testes

```bash
npm test
npm run typecheck
node --check docs/admin/admin.js
node --check docs/admin/login.js
```

O teste end-to-end inicia Pages Functions com Wrangler, cria um D1 local
temporário, aplica as migrations e testa login, CSRF, limite de login,
privacidade, concorrência, reserva duplicada, aprovação, rejeição,
cancelamento, conclusão, wishlist e CRUD de livros. Ele não conecta ao D1
remoto nem cria registros de teste em produção.

## Configuração inicial no Cloudflare

O projeto Pages `o-livreiro` e o banco D1 já existem no ambiente atual. Para
uma instalação nova, autentique-se e crie os recursos:

```bash
npx wrangler login
npx wrangler whoami
npm run db:create
```

Use o ID retornado pelo D1 em `wrangler.jsonc`, depois crie o projeto Pages:

```bash
npx wrangler pages project create o-livreiro --production-branch main
```

### Segredos de produção e primeiro administrador

Crie três segredos independentes. Não os coloque em código, variáveis públicas,
Issues ou arquivos rastreados pelo Git.

1. `ADMIN_TOKEN`: necessário para a API administrativa interna. O token
   existente deve ser preservado; crie/defina um novo apenas se ainda não
   existir ou se estiver fazendo rotação.
2. `ADMIN_PASSWORD`: senha usada na página de login do painel. Use uma senha
   forte e exclusiva, com pelo menos 12 caracteres.
3. `ADMIN_SESSION_SECRET`: chave aleatória para assinar as sessões. Gere um
   valor diferente da senha e do token.

Gere valores localmente e use o prompt do Wrangler para cada segredo:

```bash
openssl rand -hex 32
npx wrangler pages secret put ADMIN_TOKEN --project-name=o-livreiro
npx wrangler pages secret put ADMIN_PASSWORD --project-name=o-livreiro
npx wrangler pages secret put ADMIN_SESSION_SECRET --project-name=o-livreiro
```

Cole o valor correspondente somente no prompt seguro. Não imprima ou salve
valores de produção em comandos, logs, `.dev.vars` ou GitHub. Para trocar a
senha administrativa, defina `ADMIN_PASSWORD` novamente. Para revogar todas as
sessões ativas, rotacione `ADMIN_SESSION_SECRET`.

### Migration e publicação

Antes de publicar a nova versão pela primeira vez, aplique a migration que
cria a tabela de sessões. Esse comando altera o schema do banco remoto; execute
somente como uma ação de implantação autorizada:

```bash
npm run db:migrate:remote
```

Para publicar manualmente:

```bash
npm test
npm run typecheck
npm run deploy
```

O deploy de Pages envia `docs/` junto com `functions/`; não publique apenas os
assets estáticos.

## GitHub Actions

O workflow `.github/workflows/deploy-cloudflare.yml` testa a aplicação e
publica os assets do storefront, o painel e as Pages Functions quando há push
para `main`. Ele falha com uma mensagem explícita se faltar uma das credenciais.
Não aplique migrations remotas automaticamente pelo workflow; migrations são
uma operação separada para reduzir risco de alteração de banco.

Configure estes **Repository secrets** em
`Settings > Secrets and variables > Actions`:

- `CLOUDFLARE_API_TOKEN` — crie um Custom API Token em Cloudflare com a permissão
  mínima **Account > Cloudflare Pages > Edit**, restrita à conta do projeto.
- `CLOUDFLARE_ACCOUNT_ID` — ID da conta que contém o projeto Pages.

Não é necessária permissão DNS, D1 ou Workers para o comando de deploy de Pages
com o binding já configurado. O token da API Cloudflare não deve ser confundido
com `ADMIN_TOKEN`; são credenciais distintas. Consulte a documentação oficial
de [deploy Pages com CI](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/).

## Domínio próprio, imagens e operação

O domínio padrão é `o-livreiro.pages.dev`. Para adicionar um domínio, abra
**Workers & Pages > o-livreiro > Custom domains** e siga o fluxo do dashboard.
Uma zona DNS ativa na Cloudflare é necessária para domínio próprio; ainda não
há domínio customizado configurado.

Capas aceitam URLs HTTPS externas. Não existe binding R2 nem upload de imagem.
`docs/data/store.json` contém dados públicos de contato da livraria e deve ser
atualizado antes do uso real.

Mantenha backups D1 regulares e restrinja o acesso às credenciais. O painel
permite visualizar PII para o atendimento, portanto use senhas únicas e
rotacione a chave de sessão se suspeitar de exposição. Os dados de demonstração
das migrations devem ser substituídos pelo inventário real antes de operar.

## Configuração manual ainda necessária

- Adicionar `ADMIN_PASSWORD` e `ADMIN_SESSION_SECRET` como Pages secrets; manter
  o `ADMIN_TOKEN` de produção já configurado.
- Aplicar `0003_admin_sessions.sql` no banco remoto antes de publicar o painel.
- Criar `CLOUDFLARE_API_TOKEN` com Pages Edit e confirmar o secret
  `CLOUDFLARE_ACCOUNT_ID` no GitHub para habilitar deploy automático.
- Configurar o domínio próprio/DNS se desejado.
- Atualizar contato e substituir os livros de exemplo pelos itens reais.
- Configurar backups e decidir se URLs externas de capa são suficientes.
