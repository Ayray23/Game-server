'use strict';
const VERSION = 1;
const EVENTS = Object.freeze({
  SNAPSHOT: 'hub:v1:snapshot',
  CREATE_ROOM: 'hub:v1:room:create',
  JOIN_ROOM: 'hub:v1:room:join',
  LEAVE_ROOM: 'hub:v1:room:leave',
  READY: 'hub:v1:room:ready',
  CHAT: 'hub:v1:chat:send',
  ROOM_STATE: 'hub:v1:room:state',
  MESSAGE: 'hub:v1:chat:message'
});
module.exports = { VERSION, EVENTS };
