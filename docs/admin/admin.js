const $ = (selector, scope=document) => scope.querySelector(selector);
const $$ = (selector, scope=document) => [...scope.querySelectorAll(selector)];
let csrfToken = "";
let inventory = [];
let searchTimer;

async function api(path, options={}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && typeof options.body === "string") headers["Content-Type"] = "application/json";
  if (options.method && options.method !== "GET") headers["X-CSRF-Token"] = csrfToken;
  const response = await fetch(`/admin/api/${path}`, { ...options, headers, credentials:"same-origin" });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    window.location.assign("/admin/login");
    throw new Error("Sessão encerrada. Entre novamente.");
  }
  if (!response.ok) throw new Error(data.error || "Erro na solicitação.");
  return data;
}

function escapeHtml(value="") {
  return String(value).replace(/[&<>"']/g, char =>
    ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;" })[char]);
}

function money(value) {
  return Number(value).toLocaleString("pt-BR", { style:"currency", currency:"BRL" });
}

function reportError(error) {
  $("#syncStatus").textContent = error.message || "Não foi possível atualizar os dados.";
  $("#syncStatus").classList.add("error");
}

async function refreshDashboard() {
  const data = await api("dashboard");
  $("#statTotal").textContent = data.total;
  $("#statAvailable").textContent = data.available;
  $("#statReserved").textContent = data.reserved;
  $("#statPendingReservations").textContent = data.pending_reservations;
  $("#statPendingWishes").textContent = data.pending_wishes;
}

async function refreshInventory() {
  const params = new URLSearchParams();
  const query = $("#inventorySearch").value.trim();
  const availability = $("#inventoryAvailability").value;
  if (query) params.set("q", query);
  if (availability) params.set("availability", availability);
  inventory = await api(`books?${params}`);
  $("#bookTable").innerHTML = inventory.length ? inventory.map(book => `<tr>
    <td>${escapeHtml(book.title)}<br><small>${escapeHtml(book.id)}</small></td>
    <td>${escapeHtml(book.author)}</td><td>${money(book.price)}</td>
    <td>${escapeHtml({ available:"Disponível", reserved:"Reservado", sold:"Vendido" }[book.availability] || book.availability)}</td>
    <td class="table-actions"><button data-edit="${escapeHtml(book.id)}">Editar</button><button data-delete="${escapeHtml(book.id)}">Excluir</button></td>
  </tr>`).join("") : '<tr><td colspan="5">Nenhum livro encontrado.</td></tr>';
}

async function refreshCategories() {
  const categories = await api("categories");
  const select = $("#bookCategory");
  select.innerHTML = '<option value="">Sem categoria</option>' + categories.map(category =>
    `<option value="${escapeHtml(category.name)}">${escapeHtml(category.name)}</option>`).join("");
}

async function refreshRequests() {
  const [reservations, wishes] = await Promise.all([api("reservations"), api("wishlist")]);
  renderRequests("#reservationList", reservations);
  renderRequests("#wishList", wishes);
}

function renderRequests(selector, items) {
  const isReservation = selector === "#reservationList";
  const statusLabels = {
    pending:"Pendente", approved:"Aprovada", rejected:"Recusada", completed:"Concluída",
    cancelled:"Cancelada", expired:"Expirada", fulfilled:"Atendido", unavailable:"Indisponível",
  };
  const rows = items.map(item => {
    const title = isReservation ? item.book_title : item.desired_title;
    const actions = isReservation
      ? ({ pending:["approved", "rejected", "cancelled"], approved:["completed", "cancelled"] }[item.status] || [])
      : (item.status === "pending" ? ["fulfilled", "unavailable"] : []);
    const options = [item.status, ...actions].map(status =>
      `<option value="${escapeHtml(status)}" ${status === item.status ? "selected" : ""}>${escapeHtml(statusLabels[status] || status)}</option>`);
    const contact = String(item.customer_contact || "").replace(/\D/g, "");
    const endpoint = isReservation ? "reservations" : "wishlist";
    return `<article class="request-card">
      <div>
        <h2>${escapeHtml(title || "Pedido")}</h2>
        <p>${escapeHtml(item.customer_name)} · ${escapeHtml(item.customer_contact)}</p>
        ${item.desired_author ? `<p>Autor: ${escapeHtml(item.desired_author)}</p>` : ""}
        ${item.comments ? `<p>${escapeHtml(item.comments)}</p>` : ""}
        <p>Recebido: ${escapeHtml(new Date(item.created_at).toLocaleString("pt-BR"))}</p>
        ${isReservation ? `<p>Expira: ${escapeHtml(new Date(item.expires_at).toLocaleString("pt-BR"))}</p>` : ""}
        ${contact ? `<a href="https://wa.me/${contact}" target="_blank" rel="noopener">Contatar no WhatsApp</a>` : ""}
      </div>
      <div class="request-actions">
        <label class="sr-only" for="status-${escapeHtml(item.id)}">Status</label>
        <select id="status-${escapeHtml(item.id)}" data-status-id="${escapeHtml(item.id)}" data-status-kind="${endpoint}" ${actions.length ? "" : "disabled"}>
          ${options.join("")}
        </select>
        ${isReservation ? "" : `<button class="delete-request" data-wish-delete="${escapeHtml(item.id)}">Excluir pedido</button>`}
      </div>
    </article>`;
  });
  $(selector).innerHTML = rows.length ? rows.join("") : "<p>Nenhum pedido recebido.</p>";
}

async function loadEverything() {
  $("#syncButton").disabled = true;
  $("#syncStatus").textContent = "Carregando dados da API…";
  $("#syncStatus").classList.remove("error");
  try {
    await Promise.all([refreshDashboard(), refreshInventory(), refreshRequests(), refreshCategories()]);
    $("#syncStatus").textContent = "Dados atualizados";
  } catch (error) {
    reportError(error);
  } finally {
    $("#syncButton").disabled = false;
  }
}

function openEditor(book=null) {
  const form = $("#bookForm");
  form.reset();
  $("#editorMessage").textContent = "";
  $("#editorMessage").classList.remove("error");
  $("#editorTitle").textContent = book ? "Editar livro" : "Novo livro";
  if (book) {
    form.elements.id.value = book.id;
    form.elements.title.value = book.title;
    form.elements.author.value = book.author;
    form.elements.publisher.value = book.publisher || "";
    form.elements.year.value = book.year || "";
    form.elements.category.value = book.category || "";
    form.elements.price.value = book.price;
    form.elements.condition.value = book.condition;
    form.elements.availability.value = book.availability;
    form.elements.description.value = book.description || "";
    form.elements.cover.value = book.cover || "";
    form.elements.featured.checked = Boolean(book.featured);
  } else {
    form.elements.id.value = "";
    form.elements.availability.value = "available";
  }
  $("#bookEditor").showModal();
}

$$("[data-admin-page]").forEach(button => button.addEventListener("click", () => {
  $$("[data-admin-page]").forEach(item => item.classList.toggle("active", item === button));
  $$(".admin-page").forEach(page => page.classList.toggle("active", page.id === button.dataset.adminPage));
}));

$("#addBook").addEventListener("click", () => openEditor());
$("#closeEditor").addEventListener("click", () => $("#bookEditor").close());
$("#syncButton").addEventListener("click", loadEverything);
$("#inventorySearch").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => refreshInventory().catch(reportError), 250);
});
$("#inventoryAvailability").addEventListener("change", () => refreshInventory().catch(reportError));

$("#bookForm").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  data.price = Number(data.price);
  data.year = data.year ? Number(data.year) : null;
  data.featured = form.elements.featured.checked;
  const id = data.id;
  delete data.id;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api(id ? `books/${encodeURIComponent(id)}` : "books", {
      method:id ? "PUT" : "POST",
      body:JSON.stringify(data),
    });
    $("#bookEditor").close();
    await loadEverything();
  } catch (error) {
    $("#editorMessage").textContent = error.message;
    $("#editorMessage").classList.add("error");
  } finally {
    button.disabled = false;
  }
});

document.addEventListener("click", async event => {
  const edit = event.target.closest("[data-edit]");
  const remove = event.target.closest("[data-delete]");
  const removeWish = event.target.closest("[data-wish-delete]");
  if (edit) openEditor(inventory.find(book => book.id === edit.dataset.edit));
  if (remove && confirm("Excluir este livro? O histórico de reservas impede a exclusão.")) {
    try {
      await api(`books/${encodeURIComponent(remove.dataset.delete)}`, { method:"DELETE" });
      await loadEverything();
    } catch (error) { reportError(error); }
  }
  if (removeWish && confirm("Excluir este pedido e remover os dados de contato?")) {
    try {
      await api(`wishlist/${encodeURIComponent(removeWish.dataset.wishDelete)}`, { method:"DELETE" });
      await loadEverything();
    } catch (error) { reportError(error); }
  }
});

document.addEventListener("change", async event => {
  const select = event.target.closest("[data-status-id]");
  if (!select) return;
  try {
    await api(`${select.dataset.statusKind}/${encodeURIComponent(select.dataset.statusId)}`, {
      method:"PATCH",
      body:JSON.stringify({ status:select.value }),
    });
    await loadEverything();
  } catch (error) {
    reportError(error);
    await refreshRequests();
  }
});

$("#logoutButton").addEventListener("click", async () => {
  try {
    const response = await fetch("/admin/logout", {
      method:"POST",
      headers:{ "X-CSRF-Token":csrfToken },
      credentials:"same-origin",
    });
    if (!response.ok) throw new Error("Não foi possível encerrar a sessão.");
  } catch (error) {
    reportError(error);
  } finally {
    window.location.assign("/admin/login");
  }
});

async function initialize() {
  try {
    const response = await fetch("/admin/session", { credentials:"same-origin" });
    if (response.status === 401) {
      window.location.assign("/admin/login");
      return;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Não foi possível verificar a sessão.");
    csrfToken = data.csrf;
    await loadEverything();
  } catch (error) {
    reportError(error);
  }
}

initialize();
