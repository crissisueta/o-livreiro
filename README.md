# O Livreiro

Aplicação completa para uma livraria de usados, com catálogo público estático e painel privado local.

## Estrutura

- `docs/` — site público publicado pelo GitHub Pages
- `data/` — dados públicos do catálogo e configuração da loja
- `admin/` — aplicação Flask privada
- `schemas/` — exemplos dos formatos JSON
- `.github/ISSUE_TEMPLATE/` — formulários estruturados de pedidos
- `.github/workflows/` — automação de solicitações

## Início rápido

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python admin/app.py
```

Abra `http://127.0.0.1:5000`.

## Dados públicos e privacidade

`data/books.json` e `data/store.json` podem ser publicados. Nunca coloque telefone,
nome ou endereço de clientes nesses arquivos. Reservas e listas de desejos ficam
em `admin/private/` e podem ser sincronizadas com issues privadas ou com um
repositório privado. O catálogo público não recebe dados pessoais.

## GitHub Pages

Em **Settings > Pages**, selecione **Deploy from a branch**, branch `main` e pasta
`/docs`. A URL pública será semelhante a
`https://USUARIO.github.io/REPOSITORIO/`.

## Configuração do GitHub

Crie um token clássico ou fine-grained com permissão mínima de leitura/escrita
no repositório:

- `Contents: Read and write` para sincronizar arquivos
- `Issues: Read and write` para receber pedidos

Salve o token em `.env` como `GITHUB_TOKEN`. Nunca coloque o token em `docs/`,
JavaScript público ou HTML público.

```text
GITHUB_OWNER=seu-usuario
GITHUB_REPO=nome-do-repositorio
GITHUB_BRANCH=main
GITHUB_TOKEN=ghp_...
ADMIN_PASSWORD=uma-senha-forte
```

Ative Issues no repositório. Labels `reservation`, `wishlist`,
`new-book-request` e `processed` são criadas pelo workflow quando possível.

## Fluxo de pedidos

O site cria um identificador único e envia o formulário para um endpoint configurado
em `docs/config.js`. Para GitHub, use o formulário de issue ou configure
`SUBMISSION_ENDPOINT` para uma integração segura (worker, servidor privado ou
similar). O workflow incluido identifica os tipos de formulário e registra os
eventos no comentário da issue. Ele não publica dados privados no catálogo.

O envio via issue pública exige autenticação ou revisão manual do Github e pode
expor dados. Para produção, use um repositório privado ou um endpoint autenticado.

## Sincronização

O painel usa o conteúdo da API do GitHub e o SHA do commit/arquivo antes de
substituir dados. Alterações locais usam merge por ID; o painel detecta quando o
arquivo remoto mudou desde o último SHA conhecido e oferece resolução em vez de
sobrescrever silenciosamente.
