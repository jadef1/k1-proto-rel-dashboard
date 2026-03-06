import test from "node:test";
import assert from "node:assert/strict";
import {
  DIRECTIONS,
  createInitialState,
  placeFood,
  setDirection,
  step,
} from "../src/gameLogic.js";

test("snake moves one cell in active direction", () => {
  const state = {
    width: 8,
    height: 8,
    snake: [
      { x: 4, y: 4 },
      { x: 3, y: 4 },
      { x: 2, y: 4 },
    ],
    direction: DIRECTIONS.RIGHT,
    pendingDirection: DIRECTIONS.RIGHT,
    food: { x: 0, y: 0 },
    score: 0,
    status: "playing",
  };

  const next = step(state);
  assert.deepEqual(next.snake, [
    { x: 5, y: 4 },
    { x: 4, y: 4 },
    { x: 3, y: 4 },
  ]);
  assert.equal(next.score, 0);
});

test("snake grows and score increments when eating food", () => {
  const state = {
    width: 8,
    height: 8,
    snake: [
      { x: 4, y: 4 },
      { x: 3, y: 4 },
      { x: 2, y: 4 },
    ],
    direction: DIRECTIONS.RIGHT,
    pendingDirection: DIRECTIONS.RIGHT,
    food: { x: 5, y: 4 },
    score: 0,
    status: "playing",
  };

  const next = step(state, () => 0);
  assert.equal(next.snake.length, 4);
  assert.deepEqual(next.snake[0], { x: 5, y: 4 });
  assert.equal(next.score, 1);
  assert.notEqual(`${next.food.x},${next.food.y}`, "5,4");
});

test("wall collision sets game over", () => {
  const state = {
    width: 6,
    height: 6,
    snake: [
      { x: 5, y: 3 },
      { x: 4, y: 3 },
      { x: 3, y: 3 },
    ],
    direction: DIRECTIONS.RIGHT,
    pendingDirection: DIRECTIONS.RIGHT,
    food: { x: 0, y: 0 },
    score: 0,
    status: "playing",
  };

  const next = step(state);
  assert.equal(next.status, "gameOver");
});

test("self collision sets game over", () => {
  const state = {
    width: 7,
    height: 7,
    snake: [
      { x: 3, y: 3 },
      { x: 3, y: 4 },
      { x: 2, y: 4 },
      { x: 2, y: 3 },
      { x: 2, y: 2 },
      { x: 3, y: 2 },
    ],
    direction: DIRECTIONS.UP,
    pendingDirection: DIRECTIONS.LEFT,
    food: { x: 0, y: 0 },
    score: 0,
    status: "playing",
  };

  const next = step(state);
  assert.equal(next.status, "gameOver");
});

test("placeFood only chooses free cells", () => {
  const snake = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
  ];
  const food = placeFood(2, 2, snake, () => 0);
  assert.deepEqual(food, { x: 1, y: 1 });
});

test("reverse direction input is ignored", () => {
  const state = createInitialState({ width: 10, height: 10, initialLength: 3 }, () => 0);
  const changed = setDirection(state, DIRECTIONS.LEFT);
  assert.deepEqual(changed.pendingDirection, DIRECTIONS.RIGHT);
});
