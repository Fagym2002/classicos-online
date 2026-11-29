const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.ALLOWED_ORIGIN || '*', methods: ['GET', 'POST'] }
});

const PORT = process.env.PORT || 3000;
const rooms = new Map();

app.use(express.static(__dirname));
app.get('/health', (_req, res) => res.json({ ok: true, service: 'classicos-online' }));

function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from(crypto.randomBytes(6), byte => alphabet[byte % alphabet.length]).join('');
  } while (rooms.has(code));
  return code;
}

function publicRoom(room) {
  return {
    code: room.code,
    players: room.players.length,
    status: room.players.length === 2 ? 'ready' : 'waiting',
    activePlayer: room.activePlayer
  };
}

function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  const leavingRole = socket.data.player;
  socket.data.roomCode = null;
  socket.data.player = null;
  if (!room) return;

  room.players = room.players.filter(player => player.id !== socket.id);
  socket.leave(code);

  if (room.players.length === 0) {
    rooms.delete(code);
    return;
  }

  // If the active player leaves, the remaining player becomes active.
  if (room.activePlayer === leavingRole) {
    room.activePlayer = room.players[0].role;
  }
  io.to(code).emit('room-update', publicRoom(room));
  io.to(code).emit('peer-left');
}

io.on('connection', socket => {
  socket.on('create-room', (callback = () => {}) => {
    leaveRoom(socket);
    const code = makeCode();
    const room = {
      code,
      players: [{ id: socket.id, role: 'host' }],
      activePlayer: 'host'
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.player = 'host';
    callback({ ok: true, room: publicRoom(room), role: 'host' });
  });

  socket.on('join-room', (rawCode, callback = () => {}) => {
    const code = String(rawCode || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return callback({ ok: false, error: 'Sala não encontrada. Confira o código.' });
    if (room.players.length >= 2) return callback({ ok: false, error: 'Esta sala já está completa.' });

    leaveRoom(socket);
    room.players.push({ id: socket.id, role: 'guest' });
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.player = 'guest';

    const state = publicRoom(room);
    io.to(code).emit('room-update', state);
    callback({ ok: true, room: state, role: 'guest' });
  });

  socket.on('pass-turn', (callback = () => {}) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || room.players.length !== 2) {
      return callback({ ok: false, error: 'A sala precisa ter dois jogadores.' });
    }
    if (socket.data.player !== room.activePlayer) {
      return callback({ ok: false, error: 'Ainda não é sua vez.' });
    }
    room.activePlayer = room.activePlayer === 'host' ? 'guest' : 'host';
    io.to(code).emit('turn-changed', { activePlayer: room.activePlayer });
    callback({ ok: true, activePlayer: room.activePlayer });
  });

  // Relays a small input event to the other player only during the sender's turn.
  // This is a communication foundation, not synchronized emulator gameplay.
  socket.on('player-input', (payload, callback = () => {}) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || room.players.length !== 2) {
      return callback({ ok: false, error: 'A sala ainda não está pronta.' });
    }
    if (socket.data.player !== room.activePlayer) {
      return callback({ ok: false, error: 'Você não está com o controle neste turno.' });
    }
    if (!payload || typeof payload !== 'object' || !['up','down','left','right','a','b','x','y','start','select'].includes(payload.button)) {
      return callback({ ok: false, error: 'Comando de controle inválido.' });
    }
    socket.to(code).emit('remote-input', {
      player: socket.data.player,
      button: payload.button,
      pressed: Boolean(payload.pressed)
    });
    callback({ ok: true });
  });

  // Sinalização WebRTC restrita aos dois membros da sala.
  socket.on('rtc-offer', payload => {
    const room = rooms.get(socket.data.roomCode);
    if (socket.data.player !== 'host' || !room || room.players.length !== 2 || !payload || payload.type !== 'offer') return;
    socket.to(room.code).emit('rtc-offer', payload);
  });

  socket.on('rtc-answer', payload => {
    const room = rooms.get(socket.data.roomCode);
    if (socket.data.player !== 'guest' || !room || room.players.length !== 2 || !payload || payload.type !== 'answer') return;
    socket.to(room.code).emit('rtc-answer', payload);
  });

  socket.on('rtc-ice', payload => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.players.length !== 2 || !payload || typeof payload !== 'object') return;
    socket.to(room.code).emit('rtc-ice', payload);
  });

  socket.on('leave-room', () => leaveRoom(socket));
  socket.on('disconnect', () => leaveRoom(socket));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('Clássicos Online server listening on port ' + PORT);
});
