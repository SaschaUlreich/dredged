// Hold a card, then swipe: up and to the right saves, straight up picks a haul.
// Letting go without swiping keeps the menu open, so both can also be tapped.
const HOLD = 380;
const SLOP = 10;
const REACH = 30;

const icon = (path) => `<svg viewBox="0 0 16 16" aria-hidden="true">${path}</svg>`;
const ACTIONS = [
  { name: "save", label: "Salvage", dx: 66, dy: -70, icon: icon('<path d="M2.8 2.8h8.4l2 2v8.4H2.8z"/><path d="M5.2 2.8v3.4h5V2.8M4.8 13.2V9h6.4v4.2"/>') },
  { name: "choose", label: "Choose a board", dx: -14, dy: -112, icon: icon('<path d="M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z"/>') },
];

// Returns a function that adds the gesture to an area. The slider stays free of it: listeners
// that may stop the scrolling make every swipe wait for them.
export function holdMenu({ find, run }) {
  let timer = 0;
  let start = null;
  let menu = null;

  const forget = () => {
    clearTimeout(timer);
    start = null;
  };

  function close() {
    if (!menu) return;
    menu.card.classList.remove("held");
    menu.root.remove();
    menu = null;
  }

  function choose(name) {
    const { item, card } = menu;
    close();
    run(name, item, card);
  }

  function open(card, item, x, y) {
    const flip = y < 150 ? -1 : 1;
    const root = document.createElement("div");
    root.className = "hold";
    const label = document.createElement("p");
    root.append(label);

    const width = document.documentElement.clientWidth;
    const saveX = Math.min(x + ACTIONS[0].dx, width - 40);
    const spots = ACTIONS.map((action, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.innerHTML = action.icon;
      button.setAttribute("aria-label", action.label);
      const spot = {
        ...action,
        button,
        x: index ? Math.max(40, Math.min(x + action.dx, saveX - 76)) : saveX,
        y: y + action.dy * flip,
      };
      button.style.left = `${spot.x}px`;
      button.style.top = `${spot.y}px`;
      button.onclick = () => choose(action.name);
      root.append(button);
      return spot;
    });
    label.style.top = `${Math.max(12, Math.min(...spots.map((s) => s.y)) - 72)}px`;
    label.textContent = "Swipe to a button";
    root.addEventListener("click", (event) => event.target === root && close());
    document.body.append(root);
    card.classList.add("held");
    navigator.vibrate?.(12);
    menu = { root, card, item, spots, label, x, y, active: null };
  }

  // The direction of the finger decides, so nobody has to hit the button exactly.
  function aim(x, y) {
    const dx = x - menu.x;
    const dy = y - menu.y;
    let best = null;
    if (Math.hypot(dx, dy) >= REACH) {
      const angle = Math.atan2(dy, dx);
      for (const spot of menu.spots) {
        const turn = Math.abs(Math.atan2(Math.sin(angle - Math.atan2(spot.y - menu.y, spot.x - menu.x)), Math.cos(angle - Math.atan2(spot.y - menu.y, spot.x - menu.x))));
        if (turn < 0.9 && (!best || turn < best.turn)) best = { spot, turn };
      }
    }
    const active = best?.spot ?? null;
    if (active === menu.active) return;
    menu.active = active;
    for (const spot of menu.spots) spot.button.classList.toggle("active", spot === active);
    menu.label.textContent = active ? active.label : "Swipe to a button";
    if (active) navigator.vibrate?.(6);
  }

  addEventListener("keydown", (event) => event.key === "Escape" && close());

  return (area) => {
    area.addEventListener("touchstart", (event) => {
      forget();
      if (menu || event.touches.length > 1) return;
      const card = event.target.closest(".card");
      const item = card && find(card);
      if (!item) return;
      const { clientX: x, clientY: y } = event.touches[0];
      start = { x, y };
      timer = setTimeout(() => open(card, item, x, y), HOLD);
    }, { passive: true });

    area.addEventListener("touchmove", (event) => {
      if (!start) return;
      const { clientX: x, clientY: y } = event.touches[0];
      if (menu) {
        event.preventDefault(); // no scrolling while the menu is open
        aim(x, y);
      } else if (Math.hypot(x - start.x, y - start.y) > SLOP) {
        forget();
      }
    }, { passive: false });

    area.addEventListener("touchend", (event) => {
      if (menu && start) {
        event.preventDefault(); // no click on the card below
        if (menu.active) choose(menu.active.name);
      }
      forget();
    }, { passive: false });

    area.addEventListener("touchcancel", () => {
      forget();
      close();
    });
    // Android opens its own menu for images on a long press.
    area.addEventListener("contextmenu", (event) => (start || menu) && event.preventDefault());
  };
}
