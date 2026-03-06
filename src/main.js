import {
  DEFAULT_CONFIG,
  DIRECTIONS,
  createInitialState,
  restart,
  setDirection,
  step,
  togglePause,
} from "./gameLogic.js";

const TICK_MS = 140;

const boardEl = document.querySelector("[data-board]");
const scoreEl = document.querySelector("[data-score]");
const statusEl = document.querySelector("[data-status]");
const restartButton = document.querySelector("[data-restart]");
const pauseButton = document.querySelector("[data-pause]");
const controls = document.querySelector("[data-controls]");

let state = createInitialState(DEFAULT_CONFIG);
let timerId = null;

startTimer();
render();

window.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  const direction = keyToDirection(key);

  if (direction) {
    event.preventDefault();
    state = setDirection(state, direction);
    return;
  }

  if (key === " " || key === "p") {
    event.preventDefault();
    state = togglePause(state);
    render();
  }

  if (key === "r") {
    event.preventDefault();
    handleRestart();
  }
});

restartButton.addEventListener("click", handleRestart);
pauseButton.addEventListener("click", () => {
  state = togglePause(state);
  render();
});

controls.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-direction]");
  if (!button) {
    return;
  }
  const direction = DIRECTIONS[button.dataset.direction];
  if (direction) {
    state = setDirection(state, direction);
  }
});

function startTimer() {
  if (timerId) {
    clearInterval(timerId);
  }

  timerId = setInterval(() => {
    state = step(state);
    render();
  }, TICK_MS);
}

function handleRestart() {
  state = restart(state);
  render();
}

function render() {
  renderBoard();
  scoreEl.textContent = String(state.score);

  const labels = {
    playing: "Running",
    paused: "Paused",
    gameOver: "Game Over",
    won: "You Win",
  };
  statusEl.textContent = labels[state.status];
  pauseButton.textContent = state.status === "paused" ? "Resume" : "Pause";
}

function renderBoard() {
  boardEl.style.setProperty("--cols", String(state.width));
  boardEl.style.setProperty("--rows", String(state.height));
  boardEl.textContent = "";

  const snakeCells = new Set(state.snake.map((segment) => `${segment.x},${segment.y}`));
  const head = state.snake[0];
  const foodKey = state.food ? `${state.food.x},${state.food.y}` : null;

  for (let y = 0; y < state.height; y += 1) {
    for (let x = 0; x < state.width; x += 1) {
      const cell = document.createElement("div");
      cell.className = "cell";
      const key = `${x},${y}`;

      if (snakeCells.has(key)) {
        cell.classList.add("snake");
        if (head.x === x && head.y === y) {
          cell.classList.add("head");
        }
      } else if (foodKey === key) {
        cell.classList.add("food");
      }

      boardEl.appendChild(cell);
    }
  }
}

function keyToDirection(key) {
  const keyMap = {
    arrowup: DIRECTIONS.UP,
    w: DIRECTIONS.UP,
    arrowdown: DIRECTIONS.DOWN,
    s: DIRECTIONS.DOWN,
    arrowleft: DIRECTIONS.LEFT,
    a: DIRECTIONS.LEFT,
    arrowright: DIRECTIONS.RIGHT,
    d: DIRECTIONS.RIGHT,
  };

  return keyMap[key] ?? null;
}
