const $ = (selector, scope=document) => scope.querySelector(selector);
const $$ = (selector, scope=document) => [...scope.querySelectorAll(selector)];
const money = value => Number(value).toLocaleString("pt-BR", { style:"currency", currency:"BRL" });

async function api(path, options={}) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Erro na requisição");
  return data;
}

async function refreshDashboard() {
  try {
    const data = await api("/api/dashboard");
    $("#statTotal").textContent = data.total;
    $("#statAvailable").textContent = data.available;
    $("#statReserved").textContent = data.reserved;
    $("#statPendingReservations").textContent = data.pending_reservations;
    $("#statPendingWishes").textContent = data.pending_wishes;
    $("#syncStatus").textContent = data.last_sync ? `Última: ${new Date(data.last_sync).toLocaleString("pt-BR")}` : "Ainda não sincronizado";
  } catch (error) { $("#syncStatus").textContent = error.message; }
}

async function refreshInventory() {
  const books = await api("/api/books");
  $("#bookTable").innerHTML = books.map(book => `<tr>
    <td>${escapeHtml(book.title)}<br><small>${book.id}</small></td><td>${escapeHtml(book.author)}</td><td>${money(book.price)}</td>
    <td>${book.available ? "Disponível" : "Reservado"}</td>
    <td class="table-actions"><button data-edit="${book.id}">Editar</button><button data-delete="${book.id}">Excluir</button></td>
  </tr>`).join("");
}

function escapeHtml(value="") {
  return String(value).replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;" })[char]);
}

function openEditor(book=null) {
  const form = $("#bookForm");
  form.reset();
  $("#editorTitle").textContent = book ? "Editar livro" : "Novo livro";
  if (book) Object.entries(book).forEach(([key,value]) => {
    if (form.elements[key]) {
      if (key === "available") form.elements[key].value = String(value);
      else if (key === "featured") form.elements[key].checked = Boolean(value);
      else form.elements[key].value = value ?? "";
    }
  });
  $("#bookEditor").showModal();
}

async function refreshRequests() {
  const [reservations,wishes] = await Promise.all([api("/api/reservations"), api("/api/wishes")]);
  renderRequests("#reservationList", reservations, ["pending","approved","rejected","completed"]);
  renderRequests("#wishList", wishes, ["pending","fulfilled","unavailable"]);
}

function renderRequests(selector, items, statuses) {
  $(selector).innerHTML = items.length ? items.map(item => `<article class="request-card">
    <div><h3>${escapeHtml(item.title || item.book_id || "Pedido")}</h3>
      <p>${escapeHtml(item.name || "Cliente")} · ${escapeHtml(item.contact || "Contato no issue")}</p>
      <p>${escapeHtml(item.comments || "")}</p>
      ${item.issue_url ? `<a href="${item.issue_url}" target="_blank">Abrir issue no GitHub</a>` : ""}
    </div>
    <select data-request-status="${item.request_id}" data-request-kind="${selector === "#reservationList" ? "reservations" : "wishes"}">
      ${statuses.map(status => `<option value="${status}" ${item.status === status ? "selected" : ""}>${status}</option>`).join("")}
    </select>
  </article>`).join("") : "<p>Nenhum pedido recebido.</p>";
}

$$("[data-admin-page]").forEach(button => button.addEventListener("click", () => {
  $$("[data-admin-page]").forEach(item => item.classList.toggle("active", item === button));
  $$(".admin-page").forEach(page => page.classList.toggle("active", page.id === button.dataset.adminPage));
}));

$("#addBook").addEventListener("click", () => openEditor());
$("#closeEditor").addEventListener("click", () => $("#bookEditor").close());
$("#bookForm").addEventListener("submit", async event => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget).entries());
  data.featured = $("[name=featured]").checked;
  try {
    const saved = await api("/api/books", { method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify(data) });
    const cover = $("#coverFile").files[0];
    if (cover) {
      const form = new FormData(); form.append("cover", cover);
      await api(`/api/books/${encodeURIComponent(saved.id)}/cover`, { method:"POST", body:form });
    }
    $("#bookEditor").close(); await refreshInventory(); await refreshDashboard();
  } catch (error) { alert(error.message); }
});

document.addEventListener("click", async event => {
  const edit = event.target.closest("[data-edit]");
  const remove = event.target.closest("[data-delete]");
  if (edit) {
    const books = await api("/api/books");
    openEditor(books.find(book => book.id === edit.dataset.edit));
  }
  if (remove && confirm("Excluir este livro?")) {
    await api(`/api/books/${encodeURIComponent(remove.dataset.delete)}`, { method:"DELETE" });
    await refreshInventory(); await refreshDashboard();
  }
});

document.addEventListener("change", async event => {
  const select = event.target.closest("[data-request-status]");
  if (!select) return;
  try {
    await api(`/api/requests/${select.dataset.requestKind}/${encodeURIComponent(select.dataset.requestStatus)}`, {
      method:"PATCH", headers:{ "Content-Type":"application/json" }, body:JSON.stringify({ status:select.value })
    });
  } catch (error) { alert(error.message); }
});

$("#syncButton").addEventListener("click", async () => {
  $("#syncButton").disabled = true;
  $("#syncStatus").textContent = "Sincronizando...";
  try {
    await api("/api/sync", { method:"POST" });
    await Promise.all([refreshDashboard(), refreshInventory(), refreshRequests()]);
  } catch (error) {
    if (error.message.includes("conflitantes")) {
      const choice = confirm("Mudanças remotas foram detectadas. OK para manter remoto; Cancelar para manter local.");
      if (choice) {
        try { await api("/api/sync/resolve", { method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify({ choice:"remote" }) }); }
        catch (resolveError) { alert(resolveError.message); }
      } else {
        try { await api("/api/sync/resolve", { method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify({ choice:"local" }) }); }
        catch (resolveError) { alert(resolveError.message); }
      }
    } else alert(error.message);
  } finally {
    $("#syncButton").disabled = false;
    await refreshDashboard();
  }
});

Promise.all([refreshDashboard(), refreshInventory(), refreshRequests()]);
