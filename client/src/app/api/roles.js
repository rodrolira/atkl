import api from './axios';

export const getRolesRequest = () => api.get('/roles');

export const createRoleRequest = (label) => api.post('/roles', { label });

export const updateRoleRequest = (id, label) => api.put(`/roles/${id}`, { label });

export const deleteRoleRequest = (id) => api.delete(`/roles/${id}`);
