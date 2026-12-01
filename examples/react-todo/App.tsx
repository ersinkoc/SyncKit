/**
 * React Todo App with SyncKit
 * Demonstrates an offline-first todo list with optimistic updates, automatic retries
 * and handling of operations that finally failed.
 */

import { useRef, useState, type FormEvent } from 'react'
import { SyncKitProvider, useSync, useSyncStatus, useSyncQueue, useOnline } from '@oxog/synckit/react'
import { analyticsPlugin } from '@oxog/synckit/plugins'
import type { Operation, SyncKitConfig } from '@oxog/synckit'

type Priority = 'low' | 'medium' | 'high'

interface Todo {
  id: string
  title: string
  completed: boolean
  priority: Priority
}

/** An operation that failed and has no automatic retry scheduled (attempts exhausted or a 4xx error). */
function gaveUp(op: Operation): boolean {
  return op.status === 'failed' && typeof op.nextRetryAt !== 'number'
}

function TodoApp() {
  const { push, remove, retry } = useSync()
  const { pending, syncing, failed, total } = useSyncStatus()
  const queue = useSyncQueue()
  const isOnline = useOnline()
  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState<Priority>('medium')
  const [todos, setTodos] = useState<Todo[]>([])
  // operationId -> how to undo its optimistic UI change
  const undo = useRef(new Map<string, () => void>())

  /** Apply an optimistic change and queue the matching request. */
  const pushOptimistic = (
    operation: { resource: string; method: string; payload: unknown },
    apply: () => void,
    revert: () => void
  ) => {
    apply()
    const { operationId } = push({
      ...operation,
      optimistic: true,
      onSuccess: () => undo.current.delete(operationId),
      // Called for every failed attempt; retries continue, so do not revert here.
      onError: (error) => console.warn(`[todo] ${operation.method} ${operation.resource} failed:`, error.message),
    })
    undo.current.set(operationId, revert)
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return

    const todo: Todo = {
      id: Date.now().toString(),
      title: title.trim(),
      completed: false,
      priority,
    }

    pushOptimistic(
      { resource: 'todos', method: 'POST', payload: todo },
      () => setTodos((prev) => [...prev, todo]),
      () => setTodos((prev) => prev.filter((t) => t.id !== todo.id))
    )

    setTitle('')
    setPriority('medium')
  }

  const handleDelete = (todo: Todo) => {
    pushOptimistic(
      { resource: `todos/${todo.id}`, method: 'DELETE', payload: null },
      () => setTodos((prev) => prev.filter((t) => t.id !== todo.id)),
      () => setTodos((prev) => [...prev, todo])
    )
  }

  const handleToggle = (todo: Todo) => {
    const updated = { ...todo, completed: !todo.completed }
    pushOptimistic(
      { resource: `todos/${todo.id}`, method: 'PUT', payload: updated },
      () => setTodos((prev) => prev.map((t) => (t.id === todo.id ? updated : t))),
      () => setTodos((prev) => prev.map((t) => (t.id === todo.id ? todo : t)))
    )
  }

  /** Give up on a failed operation: drop it from the queue and undo its optimistic change. */
  const discard = (op: Operation) => {
    remove(op.id)
    undo.current.get(op.id)?.()
    undo.current.delete(op.id)
  }

  const failedOperations = queue.filter(gaveUp)

  return (
    <div className="app">
      {/* Status Bar */}
      <div className={`status-bar ${isOnline ? 'online' : 'offline'}`}>
        <div className="status-indicator">
          <span className="dot"></span>
          {isOnline ? 'Online' : 'Offline'}
        </div>
        <div className="sync-stats">
          <span>Queue: {total}</span>
          <span>Pending: {pending}</span>
          <span>Syncing: {syncing}</span>
          {failed > 0 && <span className="error">Failed: {failed}</span>}
        </div>
      </div>

      {/* Add Todo Form */}
      <form onSubmit={handleSubmit} className="add-todo">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What needs to be done?"
          className="todo-input"
        />
        <select
          value={priority}
          onChange={(e) => setPriority(e.target.value as Priority)}
          className="priority-select"
        >
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
        </select>
        <button type="submit" className="add-button">
          Add Todo
        </button>
      </form>

      {/* Todo List */}
      <div className="todo-list">
        {todos.map((todo) => (
          <div key={todo.id} className={`todo-item ${todo.completed ? 'completed' : ''} priority-${todo.priority}`}>
            <input
              type="checkbox"
              checked={todo.completed}
              onChange={() => handleToggle(todo)}
              className="todo-checkbox"
            />
            <span className="todo-title">{todo.title}</span>
            <span className="todo-priority">{todo.priority}</span>
            <button onClick={() => handleDelete(todo)} className="delete-button">
              Delete
            </button>
          </div>
        ))}
      </div>

      {/* Sync Queue Debug Panel */}
      {queue.length > 0 && (
        <div className="debug-panel">
          <h3>Sync Queue ({queue.length})</h3>
          {queue.map((op) => (
            <div key={op.id} className={`queue-item status-${op.status}`}>
              <span className="method">{op.method}</span>
              <span className="resource">{op.resource}</span>
              <span className="status">{op.status}</span>
              {op.attempts > 0 && <span className="attempts">Attempts: {op.attempts}</span>}
            </div>
          ))}
        </div>
      )}

      {/* Operations that will not be retried automatically */}
      {failedOperations.length > 0 && (
        <div className="error-panel">
          <h3>Failed Operations</h3>
          {failedOperations.map((op) => (
            <div key={op.id} className="error-item">
              <span>
                {op.method} {op.resource}
              </span>
              <span>{op.lastError}</span>
              <button onClick={() => void retry(op.id)}>Retry</button>
              <button onClick={() => discard(op)}>Discard</button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const config: SyncKitConfig = {
  name: 'todo-app',
  storage: 'indexeddb',
  executor: async (operation) => {
    // Simulated API call; replace with fetch(`/api/${operation.resource}`, ...)
    console.log('Syncing:', operation.method, operation.resource)
    await new Promise((resolve) => setTimeout(resolve, 500))

    // Fail now and then to show automatic retries. Errors with an HTTP `status`
    // of 5xx (or no status) are retried; 4xx (except 408/429) are not.
    if (Math.random() < 0.3) {
      throw Object.assign(new Error('HTTP 503'), { status: 503 })
    }
    return { success: true, data: operation.payload }
  },
  conflictStrategy: 'last-write-wins',
  retry: {
    maxAttempts: 3,
    backoff: 'exponential',
    baseDelay: 1000,
    maxDelay: 10000,
  },
}

export default function App() {
  return (
    <SyncKitProvider config={config} plugins={[analyticsPlugin()]} fallback={<p>Loading...</p>}>
      <TodoApp />
    </SyncKitProvider>
  )
}
