// routes/roles.routes.js
import express from 'express'
import RoleController from '../controllers/role.controller.js'
import { verifyTokenAdmin } from '../middlewares/verifyTokenAdmin.js'
import { validarIdNumerico } from '../middlewares/validarIdNumerico.js'

const router = express.Router()

// El listado es público: lo pide el desplegable del formulario de artista.
// El alta/edición/borrado del catálogo es solo de admin, igual que géneros.
// Antes este archivo hacía un `SELECT id, label FROM roles` a mano; ahora pasa
// por el servicio para que el orden y los campos sean los mismos en todo el ABM.
router.get('/roles', RoleController.getAllRoles)

router.post('/roles', verifyTokenAdmin, RoleController.createRole)

router.put('/roles/:id', verifyTokenAdmin, validarIdNumerico(), RoleController.updateRole)

router.delete('/roles/:id', verifyTokenAdmin, validarIdNumerico(), RoleController.deleteRole)

export default router
