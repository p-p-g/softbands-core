#!/bin/bash

# Cleanup on exit
cleanup() {
  echo ""
  echo "Shutting down..."
  kill $NODE_PID $FRONTEND_PID 2>/dev/null
  exit 0
}
trap cleanup SIGINT SIGTERM

# Kill existing process on port 8545
EXISTING=$(lsof -ti:8545 2>/dev/null)
if [ -n "$EXISTING" ]; then
  echo "Killing existing process on port 8545..."
  kill -9 $EXISTING 2>/dev/null
  sleep 2
fi

# Start Hardhat node
echo "Starting Hardhat node..."
npx hardhat node &
NODE_PID=$!
echo "Waiting for node to start..."
sleep 6

# Deploy contracts
echo "Deploying contracts..."
npx hardhat run scripts/deploy2.js --network localhost
if [ $? -ne 0 ]; then
  echo "Deploy failed!"
  kill $NODE_PID 2>/dev/null
  exit 1
fi

# Start frontend
echo "Starting frontend..."
cd frontend && npm run dev &
FRONTEND_PID=$!
cd ..

echo ""
echo "==================================="
echo "  All running!"
echo "  Frontend: http://localhost:5173"
echo "  Hardhat:  http://127.0.0.1:8545"
echo "  Press Ctrl+C to stop everything"
echo "==================================="

wait
