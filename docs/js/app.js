const state = { books: [], catalogue: [], store: null, requestInProgress: false };
const $ = (selector, scope=document) => scope.querySelector(selector);
const $$ = (selector, scope=document) => [...scope.querySelectorAll(selector)];
const money = value => Number(value).toLocaleString("pt-BR", { style:"currency", currency:"BRL" });
const apiBase = (window.O_LIVREIRO_CONFIG?.API_BASE_URL || "").replace(/\/+$/, "");

async function api(path, options={}) {
  let response;
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...options,
      headers: { ...(options.body ? { "Content-Type":"application/json" } : {}), ...options.headers },
    });
  } catch {
    throw new Error("Não foi possível conectar. Verifique sua conexão e tente novamente.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || "O serviço está temporariamente indisponível.");
  return data;
}

function coverMarkup(book) {
  return `<div class="cover-fallback"><strong>${escapeHtml(book.title)}</strong><small>${escapeHtml(book.author)}</small></div>`;
}

function escapeHtml(value="") {
  return String(value).replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;" })[char]);
}

function bookCard(book) {
  const available = book.availability === "available" || book.available === true;
  const cover = book.cover || book.cover_image || "";
  return `<button class="book-card" data-book-id="${escapeHtml(book.id)}" aria-label="Ver ${escapeHtml(book.title)}">
    <div class="book-cover">${coverMarkup(book)}${cover ? `<img src="${escapeHtml(cover)}" alt="Capa de ${escapeHtml(book.title)}">` : ""}</div>
    <h3>${escapeHtml(book.title)}</h3><span class="author">${escapeHtml(book.author)}</span>
    <span class="price ${available ? "" : "unavailable"}">${available ? money(book.price) : "Indisponível"}</span>
  </button>`;
}

function setLoading(container, message) {
  container.innerHTML = `<p class="empty-state" role="status">${escapeHtml(message)}</p>`;
}

function renderCatalogue(books=state.catalogue) {
  const container = $("#catalogueGrid");
  container.innerHTML = books.length ? books.map(bookCard).join("") : "<p class=\"empty-state\">Nenhum livro encontrado com esses filtros.</p>";
  $("#bookCount").textContent = `${books.length} ${books.length === 1 ? "título" : "títulos"}`;
}

async function refreshCatalogue() {
  const container = $("#catalogueGrid");
  setLoading(container, "Buscando no acervo…");
  const params = new URLSearchParams();
  const query = $("#searchInput").value.trim();
  const category = $("#genreFilter").value;
  if (query) params.set("q", query);
  if (category) params.set("category", category);
  params.set("sort", $("#sortSelect").value);
  try {
    state.catalogue = await api(`/api/books?${params}`);
    renderCatalogue();
  } catch (error) {
    setLoading(container, error.message);
    $("#bookCount").textContent = "";
  }
}

async function openBook(id) {
  const book = state.books.find(item => item.id === id) || state.catalogue.find(item => item.id === id);
  if (!book) return;
  $("#bookDialogContent").innerHTML = '<p class="empty-state">Carregando os detalhes do livro…</p>';
  $("#bookDialog").showModal();
  let details = book;
  try {
    details = await api(`/api/books/${encodeURIComponent(id)}`);
  } catch (error) {
    $("#bookDialogContent").innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
    return;
  }
  state.books = state.books.map(item => item.id === id ? details : item);
  state.catalogue = state.catalogue.map(item => item.id === id ? details : item);
  const available = details.availability === "available" || details.available === true;
  const category = details.category || details.genre || "";
  const cover = details.cover || details.cover_image || "";
  $("#bookDialogContent").innerHTML = `<div class="dialog-layout">
    <div class="book-cover">${coverMarkup(details)}${cover ? `<img src="${escapeHtml(cover)}" alt="Capa de ${escapeHtml(details.title)}">` : ""}</div>
    <div>
      <p class="eyebrow">${escapeHtml(category)}</p><h2>${escapeHtml(details.title)}</h2>
      <p class="author">por ${escapeHtml(details.author)}</p>
      <p class="description">${escapeHtml(details.description)}</p>
      <dl class="detail-meta">
        <div><dt>Editora</dt><dd>${escapeHtml(details.publisher || "Não informado")}</dd></div>
        <div><dt>Ano</dt><dd>${details.year || "Não informado"}</dd></div>
        <div><dt>Condição</dt><dd>${escapeHtml(details.condition || "Não informado")}</dd></div>
        <div><dt>Preço</dt><dd>${money(details.price)}</dd></div>
        <div><dt>Disponibilidade</dt><dd>${available ? "Disponível" : "Indisponível"}</dd></div>
      </dl>
      <p><small>Código ${escapeHtml(details.id)}</small></p>
      <div class="detail-actions">
        <button class="primary-button" id="reserveBook" ${available ? "" : "disabled"}>Reservar este livro</button>
        <button class="secondary-button" id="wishBook">Adicionar à lista de desejos</button>
      </div>
    </div>
  </div>`;
  $("#reserveBook")?.addEventListener("click", () => openRequestForm(details, "reservation"));
  $("#wishBook").addEventListener("click", () => openRequestForm(details, "wishlist"));
}

function openRequestForm(book, kind) {
  $("#bookDialog").close();
  navigate("wishlist");
  const form = $("#wishForm");
  form.elements.type.value = kind;
  form.elements.book_id.value = book.id;
  form.elements.title.value = book.title;
  form.elements.author.value = book.author;
  $("#desiredBookFields").hidden = true;
  $("#wishForm button[type=submit]").textContent = kind === "reservation" ? "Solicitar reserva" : "Adicionar à lista";
  $("#wishForm").scrollIntoView({ behavior:"smooth" });
}

function navigate(page) {
  const current = $(".page.active");
  const target = document.getElementById(page);
  if (!target || current === target) return;
  current.classList.add("leaving");
  setTimeout(() => {
    current.classList.remove("active", "leaving");
    target.classList.add("active");
    $$(".book-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.page === page));
    window.scrollTo({ top:0, behavior:"smooth" });
  }, 150);
}

function showMessage(element, message, type) {
  element.textContent = message;
  element.className = `form-message ${type}`;
}

async function submitRequest(event) {
  event.preventDefault();
  if (state.requestInProgress) return;
  const form = event.currentTarget;
  const message = $(".form-message", form);
  const button = $("button[type=submit]", form);
  const data = Object.fromEntries(new FormData(form).entries());
  data.name = data.name.trim();
  data.contact = data.contact.trim();
  data.title = data.title.trim();
  data.author = data.author.trim();
  data.comments = data.comments.trim();
  if (data.name.length < 2) return showMessage(message, "Informe seu nome.", "error");
  if (!/^[0-9+() .-]{8,30}$/.test(data.contact) || data.contact.replace(/\D/g, "").length < 8) {
    return showMessage(message, "Informe um WhatsApp válido.", "error");
  }
  if (data.type === "reservation" && !data.book_id) {
    return showMessage(message, "Escolha um livro disponível para reservar.", "error");
  }
  if (data.type === "wishlist" && !data.book_id && !data.title) {
    return showMessage(message, "Informe o título desejado.", "error");
  }

  state.requestInProgress = true;
  button.disabled = true;
  button.textContent = "Enviando…";
  showMessage(message, "", "");
  const endpoint = data.type === "reservation" ? "/api/reservations" : "/api/wishlist";
  try {
    const result = await api(endpoint, { method:"POST", body:JSON.stringify(data) });
    form.reset();
    $("#desiredBookFields").hidden = false;
    form.elements.type.value = "wishlist";
    button.textContent = "Enviar pedido";
    if (data.type === "reservation") {
      showMessage(message, `Solicitação ${result.id} recebida e pendente de aprovação. A reserva ainda não está confirmada.`, "success");
    } else {
      showMessage(message, `Pedido ${result.id} recebido. A livraria entrará em contato.`, "success");
    }
  } catch (error) {
    showMessage(message, error.message, "error");
    button.textContent = data.type === "reservation" ? "Solicitar reserva" : "Enviar pedido";
  } finally {
    state.requestInProgress = false;
    button.disabled = false;
  }
}

async function initialize() {
  const catalogue = $("#catalogueGrid");
  const [storeResult, booksResult, categoriesResult] = await Promise.allSettled([
    fetch("data/store.json").then(response => {
      if (!response.ok) throw new Error("Configuração da livraria indisponível.");
      return response.json();
    }),
    api("/api/books?sort=recent"),
    api("/api/categories"),
  ]);
  if (storeResult.status === "fulfilled") {
    const store = state.store = storeResult.value;
    $("#storeName").textContent = store.name;
    $("#storeTagline").textContent = store.tagline;
    $("#heroDescription").textContent = store.description;
    $("#aboutTitle").textContent = store.name;
    $("#aboutDescription").textContent = store.description;
    $("#storeAddress").textContent = store.address;
    $("#storeHours").textContent = store.hours;
    $("#storeEmail").textContent = store.email;
    $("#whatsappLink").href = `https://wa.me/${String(store.whatsapp || "").replace(/\D/g, "")}`;
  } else {
    $("#heroDescription").textContent = "Consulte o acervo e fale com a livraria.";
    $("#storeAddress").textContent = "Consulte a livraria";
    $("#storeHours").textContent = "Consulte a livraria";
    $("#storeEmail").textContent = "Consulte a livraria";
    $("#whatsappLink").hidden = true;
  }
  if (booksResult.status === "fulfilled") {
    state.books = booksResult.value;
    $("#wishBookSelect").insertAdjacentHTML("beforeend", state.books.map(book =>
      `<option value="${escapeHtml(book.id)}">${escapeHtml(book.title)} — ${escapeHtml(book.author)}</option>`).join(""));
    $("#featuredBooks").innerHTML = state.books.filter(book => book.featured).slice(0, 4).map(bookCard).join("") || "<p>Nenhum destaque no momento.</p>";
    $("#recentBooks").innerHTML = [...state.books].slice(0, 4).map(bookCard).join("") || "<p>O acervo está vazio.</p>";
    state.catalogue = state.books;
    renderCatalogue();
  } else {
    setLoading(catalogue, booksResult.reason.message);
    $("#featuredBooks").innerHTML = "<p class=\"empty-state\">O acervo está temporariamente indisponível.</p>";
    $("#recentBooks").innerHTML = "<p class=\"empty-state\">Tente novamente mais tarde.</p>";
  }
  if (categoriesResult.status === "fulfilled") {
    $("#genreFilter").insertAdjacentHTML("beforeend", categoriesResult.value.map(category =>
      `<option value="${escapeHtml(category.slug)}">${escapeHtml(category.name)}</option>`).join(""));
  }
  if (booksResult.status === "fulfilled") refreshCatalogue();
}

let catalogueTimer;
document.addEventListener("click", event => {
  const tab = event.target.closest("[data-page]");
  if (tab) navigate(tab.dataset.page);
  const card = event.target.closest("[data-book-id]");
  if (card) openBook(card.dataset.bookId).catch(error => {
    $("#bookDialogContent").innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
  });
});
document.addEventListener("error", event => {
  const image = event.target;
  if (image instanceof HTMLImageElement && image.matches(".book-cover img")) image.remove();
}, true);
$("#searchInput").addEventListener("input", () => {
  clearTimeout(catalogueTimer);
  catalogueTimer = setTimeout(refreshCatalogue, 250);
});
$("#genreFilter").addEventListener("change", refreshCatalogue);
$("#sortSelect").addEventListener("change", refreshCatalogue);
$("#wishForm").addEventListener("submit", submitRequest);
$("#wishBookSelect").addEventListener("change", event => {
  const selected = state.books.find(book => book.id === event.target.value);
  $("#desiredBookFields").hidden = Boolean(selected);
  $("#wishForm").elements.title.value = selected?.title || "";
  $("#wishForm").elements.author.value = selected?.author || "";
});
$(".dialog-close").addEventListener("click", () => $("#bookDialog").close());
$("#bookDialog").addEventListener("click", event => {
  if (event.target === $("#bookDialog")) $("#bookDialog").close();
});
initialize();
