const form = document.querySelector("#loginForm");
const message = document.querySelector("#loginMessage");

form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true;
  message.textContent = "Verificando…";
  message.className = "form-message";
  try {
    const response = await fetch("/admin/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: new FormData(form).get("password") }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Não foi possível entrar.");
    window.location.assign("/admin/");
  } catch (error) {
    message.textContent = error.message || "Não foi possível conectar ao painel.";
    message.classList.add("error");
  } finally {
    button.disabled = false;
  }
});
