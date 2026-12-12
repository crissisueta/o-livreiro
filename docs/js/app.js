const state = { books: [], store: null };
const $ = (selector, scope=document) => scope.querySelector(selector);
const $$ = (selector, scope=document) => [...scope.querySelectorAll(selector)];
const money = value => value.toLocaleString("pt-BR", { style:"currency", currency:"BRL" });

async function fetchJson(path) {
  const response = await fetch(path, { cache:"no-store" });
  if (!response.ok) throw new Error(`Não foi possível carregar ${path}`);
  return response.json();
}

function coverMarkup(book) {
  return `<div class="cover-fallback"><strong>${escapeHtml(book.title)}</strong><small>${escapeHtml(book.author)}</small></div>`;
}

function escapeHtml(value="") {
  return String(value).replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;" })[char]);
}

function bookCard(book) {
  return `<button class="book-card" data-book-id="${book.id}" aria-label="Ver ${escapeHtml(book.title)}">
    <div class="book-cover">${coverMarkup(book)}<img src="${escapeHtml(book.cover)}" alt="Capa de ${escapeHtml(book.title)}" onerror="this.style.display='none'"></div>
    <h3>${escapeHtml(book.title)}</h3><span class="author">${escapeHtml(book.author)}</span>
    <span class="price ${book.available ? "" : "unavailable"}">${book.available ? money(book.price) : "Reservado"}</span>
  </button>`;
}

function renderCatalogue() {
  const search = $("#searchInput").value.toLowerCase().trim();
  const genre = $("#genreFilter").value;
  const sort = $("#sortSelect").value;
  let books = state.books.filter(book => book.available);
  if (search) books = books.filter(book => `${book.title} ${book.author}`.toLowerCase().includes(search));
  if (genre) books = books.filter(book => book.genre === genre);
  books.sort((a,b) => {
    if (sort === "title") return a.title.localeCompare(b.title);
    if (sort === "price-low") return a.price-b.price;
    if (sort === "price-high") return b.price-a.price;
    return String(b.added_at).localeCompare(String(a.added_at));
  });
  $("#catalogueGrid").innerHTML = books.length ? books.map(bookCard).join("") : "<p>Nenhum livro encontrado.</p>";
  $("#bookCount").textContent = `${books.length} ${books.length === 1 ? "título" : "títulos"}`;
}

function openBook(id) {
  const book = state.books.find(item => item.id === id);
  if (!book) return;
  $("#bookDialogContent").innerHTML = `<div class="dialog-layout">
    <div class="book-cover">${coverMarkup(book)}</div>
    <div>
      <p class="eyebrow">${escapeHtml(book.genre)}</p><h2>${escapeHtml(book.title)}</h2>
      <p class="author">por ${escapeHtml(book.author)}</p>
      <p class="description">${escapeHtml(book.description)}</p>
      <dl class="detail-meta">
        <div><dt>Editora</dt><dd>${escapeHtml(book.publisher || "Não informado")}</dd></div>
        <div><dt>Ano</dt><dd>${book.year || "Não informado"}</dd></div>
        <div><dt>Condição</dt><dd>${escapeHtml(book.condition)}</dd></div>
        <div><dt>Preço</dt><dd>${book.available ? money(book.price) : "Indisponível"}</dd></div>
      </dl>
      <p><small>Código ${book.id}</small></p>
      <div class="detail-actions">
        <button class="primary-button" id="reserveBook" ${book.available ? "" : "disabled"}>Reservar este livro</button>
        <button class="secondary-button" id="wishBook">Adicionar à lista de desejos</button>
      </div>
      <p class="form-message" id="detailMessage"></p>
    </div>
  </div>`;
  $("#bookDialog").showModal();
  $("#reserveBook")?.addEventListener("click", () => openReservation(book));
  $("#wishBook").addEventListener("click", () => openWishlist(book));
}

function openReservation(book) {
  if (!book.available) return;
  $("#bookDialog").close();
  navigate("wishlist");
  const select = $("#wishBookSelect");
  select.value = book.id;
  $("#desiredBookFields").hidden = true;
  $("#wishForm input[name=title]").value = book.title;
  $("#wishForm input[name=author]").value = book.author;
  $("#wishForm input[name=type]").value = "reservation";
  $("#wishForm button[type=submit]").textContent = "Solicitar reserva";
  $("#wishForm").scrollIntoView({ behavior:"smooth" });
}

function openWishlist(book) {
  $("#bookDialog").close();
  navigate("wishlist");
  $("#wishBookSelect").value = book.id;
  $("#desiredBookFields").hidden = true;
  $("#wishForm input[name=title]").value = book.title;
  $("#wishForm input[name=author]").value = book.author;
  $("#wishForm input[name=type]").value = "wishlist";
}

function navigate(page) {
  const current = $(".page.active");
  const target = document.getElementById(page);
  if (!target || current === target) return;
  current.classList.add("leaving");
  setTimeout(() => {
    current.classList.remove("active","leaving");
    target.classList.add("active");
    $$(".book-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.page === page));
    window.scrollTo({ top:0, behavior:"smooth" });
  }, 150);
}

async function submitRequest(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const message = $(".form-message", form);
  const data = Object.fromEntries(new FormData(form).entries());
  data.name = data.name.trim();
  data.contact = data.contact.trim();
  data.request_id = crypto.randomUUID ? crypto.randomUUID() : `REQ-${Date.now()}`;
  data.created_at = new Date().toISOString();
  data.status = "pending";

  if (data.name.length < 2) return showMessage(message, "Informe seu nome.", "error");
  if (!/^[0-9+() -]{8,20}$/.test(data.contact)) return showMessage(message, "Informe um WhatsApp válido.", "error");
  if (!data.book_id && !data.title?.trim()) return showMessage(message, "Informe o livro ou o título desejado.", "error");

  const config = window.O_LIVREIRO_CONFIG || {};
  if (config.SUBMISSION_ENDPOINT) {
    try {
      const response = await fetch(config.SUBMISSION_ENDPOINT, {
        method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify(data)
      });
      if (!response.ok) throw new Error();
      showMessage(message, "Pedido recebido. A confirmação ficará pendente até a análise da livraria.", "success");
      form.reset();
    } catch {
      showMessage(message, "Não foi possível enviar agora. Verifique sua conexão e tente novamente.", "error");
    }
  } else {
    const owner = config.GITHUB_OWNER;
    const repo = config.GITHUB_REPO;
    if (owner && repo) {
      const issueTitle = `[${data.type}] ${data.title || data.book_id} — ${data.request_id}`;
      const issueBody = `## Solicitação\n\n- ID: ${data.request_id}\n- Tipo: ${data.type}\n- Nome: ${data.name}\n- Contato: ${data.contact}\n- Livro: ${data.book_id || "Não listado"}\n- Título: ${data.title || ""}\n- Autor: ${data.author || ""}\n- Observações: ${data.comments || ""}\n`;
      const url = `https://github.com/${owner}/${repo}/issues/new?template=${encodeURIComponent(config.ISSUE_TEMPLATE)}&title=${encodeURIComponent(issueTitle)}&body=${encodeURIComponent(issueBody)}&labels=${encodeURIComponent(data.type)}`;
      window.open(url, "_blank", "noopener");
      showMessage(message, "Seu pedido foi preparado. Conclua o envio no GitHub; ele ainda está pendente até aprovação.", "success");
      form.reset();
    } else {
      showMessage(message, "Pedido registrado nesta demonstração. Configure o endpoint ou GitHub antes da publicação.", "success");
      form.reset();
    }
  }
}

function showMessage(element, text, type) {
  element.textContent = text;
  element.className = `form-message ${type}`;
}

async function initialize() {
  try {
    const [books, store] = await Promise.all([
      fetchJson("data/books.json"),
      fetchJson("data/store.json")
    ]);
    state.books = books;
    state.store = store;
    $("#storeName").textContent = store.name;
    $("#storeTagline").textContent = store.tagline;
    $("#heroTitle").innerHTML = `Livros usados,<br>histórias novas`;
    $("#heroDescription").textContent = store.description;
    $("#aboutTitle").textContent = store.name;
    $("#aboutDescription").textContent = store.description;
    $("#storeAddress").textContent = store.address;
    $("#storeHours").textContent = store.hours;
    $("#storeEmail").textContent = store.email;
    $("#whatsappLink").href = `https://wa.me/${store.whatsapp.replace(/\D/g,"")}`;

    const featured = books.filter(book => book.featured).slice(0,4);
    $("#featuredBooks").innerHTML = featured.map(bookCard).join("");
    const recent = [...books].sort((a,b) => String(b.added_at).localeCompare(String(a.added_at))).slice(0,4);
    $("#recentBooks").innerHTML = recent.map(bookCard).join("");

    const genres = [...new Set(books.map(book => book.genre).filter(Boolean))].sort();
    $("#genreFilter").insertAdjacentHTML("beforeend", genres.map(genre => `<option>${escapeHtml(genre)}</option>`).join(""));
    $("#wishBookSelect").insertAdjacentHTML("beforeend", books.map(book => `<option value="${book.id}">${escapeHtml(book.title)} — ${escapeHtml(book.author)}</option>`).join(""));
    renderCatalogue();
  } catch (error) {
    $("#catalogueGrid").innerHTML = `<p>Não foi possível carregar o acervo.</p>`;
  }
}

document.addEventListener("click", event => {
  const tab = event.target.closest("[data-page]");
  if (tab) navigate(tab.dataset.page);
  const card = event.target.closest("[data-book-id]");
  if (card) openBook(card.dataset.bookId);
});
$("#searchInput").addEventListener("input", renderCatalogue);
$("#genreFilter").addEventListener("change", renderCatalogue);
$("#sortSelect").addEventListener("change", renderCatalogue);
$("#wishForm").addEventListener("submit", submitRequest);
$("#wishBookSelect").addEventListener("change", event => {
  $("#desiredBookFields").hidden = Boolean(event.target.value);
});
$(".dialog-close").addEventListener("click", () => $("#bookDialog").close());
$("#bookDialog").addEventListener("click", event => { if (event.target === $("#bookDialog")) $("#bookDialog").close(); });
initialize();
