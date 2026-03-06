export const DIRECTIONS = {
  UP: { x: 0, y: -1 },
  DOWN: { x: 0, y: 1 },
  LEFT: { x: -1, y: 0 },
  RIGHT: { x: 1, y: 0 },
};

export const DEFAULT_CONFIG = {
  width: 16,
  height: 16,
  initialLength: 3,
};

export function createInitialState(config = DEFAULT_CONFIG, rng = Math.random) {
  const width = config.width ?? DEFAULT_CONFIG.width;
  const height = config.height ?? DEFAULT_CONFIG.height;
  const initialLength = config.initialLength ?? DEFAULT_CONFIG.initialLength;

  const centerX = Math.floor(width / 2);
  const centerY = Math.floor(height / 2);
  const snake = [];

  for (let i = 0; i < initialLength; i += 1) {
    snake.push({ x: centerX - i, y: centerY });
  }

  const food = placeFood(width, height, snake, rng);

  return {
    width,
    height,
    snake,
    direction: DIRECTIONS.RIGHT,
    pendingDirection: DIRECTIONS.RIGHT,
    food,
    score: 0,
    status: "playing", // playing | paused | gameOver | won
  };
}

export function setDirection(state, direction) {
  if (state.status !== "playing") {
    return state;
  }

  if (isOppositeDirection(state.direction, direction)) {
    return state;
  }

  return {
    ...state,
    pendingDirection: direction,
  };
}

export function togglePause(state) {
  if (state.status === "gameOver" || state.status === "won") {
    return state;
  }

  return {
    ...state,
    status: state.status === "paused" ? "playing" : "paused",
  };
}

export function restart(state, rng = Math.random) {
  return createInitialState(
    {
      width: state.width,
      height: state.height,
      initialLength: state.snake.length >= 3 ? 3 : state.snake.length,
    },
    rng,
  );
}

export function step(state, rng = Math.random) {
  if (state.status !== "playing") {
    return state;
  }

  const nextDirection = state.pendingDirection;
  const head = state.snake[0];
  const nextHead = {
    x: head.x + nextDirection.x,
    y: head.y + nextDirection.y,
  };

  if (isWallCollision(nextHead, state.width, state.height)) {
    return {
      ...state,
      direction: nextDirection,
      status: "gameOver",
    };
  }

  const isEating = state.food && samePoint(nextHead, state.food);
  const bodyToCheck = isEating ? state.snake : state.snake.slice(0, -1);

  if (isSelfCollision(nextHead, bodyToCheck)) {
    return {
      ...state,
      direction: nextDirection,
      status: "gameOver",
    };
  }

  const nextSnake = [nextHead, ...state.snake];
  if (!isEating) {
    nextSnake.pop();
  }

  let nextFood = state.food;
  let nextStatus = state.status;
  let nextScore = state.score;

  if (isEating) {
    nextScore += 1;
    nextFood = placeFood(state.width, state.height, nextSnake, rng);
    if (!nextFood) {
      nextStatus = "won";
    }
  }

  return {
    ...state,
    snake: nextSnake,
    direction: nextDirection,
    food: nextFood,
    score: nextScore,
    status: nextStatus,
  };
}

export function placeFood(width, height, snake, rng = Math.random) {
  const occupied = new Set(snake.map((segment) => `${segment.x},${segment.y}`));
  const freeCells = [];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const key = `${x},${y}`;
      if (!occupied.has(key)) {
        freeCells.push({ x, y });
      }
    }
  }

  if (freeCells.length === 0) {
    return null;
  }

  const index = Math.floor(rng() * freeCells.length);
  return freeCells[index];
}

function isWallCollision(point, width, height) {
  return point.x < 0 || point.y < 0 || point.x >= width || point.y >= height;
}

function isSelfCollision(point, snake) {
  return snake.some((segment) => samePoint(segment, point));
}

function samePoint(a, b) {
  return a.x === b.x && a.y === b.y;
}

function isOppositeDirection(current, next) {
  return current.x + next.x === 0 && current.y + next.y === 0;
}
