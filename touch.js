// Hold a card to save it, hold it again to take it back.
const HOLD = 420;
const SLOP = 10;

// Returns a function that adds the gesture to an area. The slider stays free of it: listeners
// that may stop the scrolling make every swipe wait for them.
export function hold({ find, run }) {
  let timer = 0;
  let start = null;
  let done = false;
  let held = null;

  const forget = () => {
    clearTimeout(timer);
    held?.classList.remove("held");
    held = start = null;
  };

  return (area) => {
    area.addEventListener("touchstart", (event) => {
      forget();
      done = false;
      if (event.touches.length > 1) return;
      const card = event.target.closest(".card");
      const item = card && find(card);
      if (!item) return;
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
      timer = setTimeout(() => {
        done = true;
        held = card;
        card.classList.add("held");
        navigator.vibrate?.(12);
        run(item);
      }, HOLD);
    }, { passive: true });
    area.addEventListener("touchmove", (event) => {
      if (start && !done && Math.hypot(event.touches[0].clientX - start.x, event.touches[0].clientY - start.y) > SLOP) forget();
    }, { passive: true });
    area.addEventListener("touchend", (event) => {
      if (done) event.preventDefault(); // no click on the card
      forget();
    }, { passive: false });
    area.addEventListener("touchcancel", forget);
    // Android opens its own menu for images on a long press.
    area.addEventListener("contextmenu", (event) => (start || done) && event.preventDefault());
  };
}
