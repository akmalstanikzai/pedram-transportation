import { uploadDocument } from './documentStorage'
import { rpc } from './operations'

const mime = { pdf:'application/pdf', jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp' }


export async function uploadEmployeeFile(employeeId, type, file, id) {
  const ext = file.name.split('.').pop().toLowerCase()
  const path = await rpc('reserve_employee_file', {p_id:id, p_employee:employeeId, p_type:type, p_name:file.name, p_mime:mime[ext], p_size:file.size})
  await uploadDocument('employee-files', path, file)
}
