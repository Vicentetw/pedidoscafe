// Tutoriales de cada pantalla (pedido del dueño 2026-12-05: "todo debe
// tener tutorial"). Un lugar único para todos los textos: al crear o
// cambiar una pantalla, se actualiza su entrada acá en el mismo cambio.
// Cada paso es una acción concreta, en el orden en que se hace.
export interface Tutorial { title: string; steps: string[]; tip?: string; }

export const TUTORIALS: Record<string, Tutorial> = {
  // ---------------------------------------------------------------- personal
  'staff-mesas': {
    title: '¿Cómo se usa Salón?',
    steps: [
      'Arriba elegís cómo ver el salón: <strong>▦ Tarjetas</strong> (todas las mesas, también las libres) o <strong>☰ Lista</strong> (sólo las abiertas). En Tarjetas, las que <strong>necesitan algo</strong> van primero, con color: 🙋 te llama, ⚠ colgada, 🧾 pide la cuenta, 🍽️ listo para llevar. Debajo, el resto por zona; las libres tienen borde punteado. Tocá una mesa ocupada para ver su detalle, o una libre y <strong>Sí</strong> para abrirla. Abajo está <strong>¿Qué significan los colores?</strong>.',
      'Al tocar una mesa, arriba ves en grande <strong>Falta cobrar $…</strong> (o <strong>✅ Todo pagado</strong>) y lo que falta entregar: <strong>🍳 en cocina</strong>, <strong>🍽️ listos para llevar</strong> y <strong>✏️ sin mandar</strong>. Debajo, los botones de lo que toca hacer. <strong>📋 Qué pidió cada uno</strong> y <strong>⋯ Más opciones</strong> (QR, cambiar de mesa, cerrar) están plegados: tocalos para abrirlos.',
      '<strong>✏️ Sin mandar</strong> es un pedido que se cargó pero nadie mandó a la cocina: no se prepara y <strong>no entra en el cobro</strong>. Mandalo desde <strong>Qué pidió cada uno</strong> o borralo. Una mesa pagada que todavía tiene algo en cocina dice, por ejemplo, <strong>✅ Pagado · 🍳 1 en cocina</strong>.',
      'En <strong>⋯ Más opciones</strong> podés <strong>📱 Mostrar QR de la mesa</strong> para que el cliente lo escanee de tu celular. Si el local eligió que el QR lo muestra el mozo, también podés <strong>Cambiar QR</strong> (el anterior deja de servir).',
      'Una mesa con algo listo para llevar muestra <strong>🍽️ N listos</strong>. Lo ves todo junto en <strong>🍽️ Para entregar</strong>. En el detalle de la mesa, cada pedido dice cuándo se entregó y quién.',
      'En el menú, cada pantalla tiene un <strong>número</strong> con lo que falta hacer; el de <strong>Salón</strong> son las mesas que te llaman, piden la cuenta o esperan que confirmes. En el celular, el botón <strong>☰</strong> muestra el total. <strong>Rojo</strong> es que algo está demorado. Baja solo cuando alguien lo resuelve.',
      'Tocá la campanita <strong>🔔</strong> (arriba en el celular; <strong>🔔 Avisos</strong> en el menú de la PC) para ver <strong>todo lo que falta hacer</strong>, un renglón por mesa y lo demorado primero: «Mesa 5: llama · 2 listos para llevar». El botón de cada renglón te lleva a resolverlo. Aunque cierres un aviso o recién entres, acá sigue hasta que alguien lo resuelva.',
      'Arriba ves las mesas abiertas con su estado ("Sirviendo", "Pago parcial", "Pagada"…) y hace cuánto se abrieron. Se actualiza sola ("● en vivo").',
      'Para un cliente sin celular: tocá <strong>+ Abrir mesa</strong>, elegí una mesa libre y cargá el pedido con + y −. Después tocá <strong>Enviar a cocina</strong>.',
      'Para agregar algo a una mesa ya abierta: tocala y usá <strong>+ Nuevo pedido</strong>.',
      'Si cerraste la carga sin enviar, el pedido queda "Sin confirmar": tocá <strong>Seguir cargando</strong> para terminarlo.',
      'Cada mesa dice quién es su mozo (o "sin mozo"). Si la abrió el cliente con el QR, queda anotado el primero que la atiende: carga un pedido, toca <strong>Ya voy</strong> o la cambia de mesa.',
      'Si un cliente toca <strong>🙋 Llamar al mozo</strong> en su celular, suena y arriba aparece una tira <strong>🙋 Mesa 5 te llama</strong>, que no tapa la pantalla. Tocá <strong>Ya voy</strong>: el aviso se apaga y en el celular del cliente deja de decir que te llamó.',
      'Si un cliente toca <strong>🧾 Pedir la cuenta</strong>, suena el aviso <strong>Mesa 5 pide la cuenta</strong>. Si podés cobrar, tocá <strong>Voy a cobrar</strong> (se abre Caja); si no, <strong>Ya voy</strong>. Si lo cerrás con <strong>✕</strong>, vuelve en un minuto y medio. En Mesas la mesa dice <strong>🧾 Pide la cuenta</strong> y, cuando alguien la atiende, <strong>Cuenta en camino</strong>. Pedir la cuenta no cobra nada: el cobro se hace como siempre.',
      'En el detalle de la mesa, al lado del nombre de cada cliente (también de quien entró y todavía no pidió) está <strong>quitar de la mesa</strong>: sirve para sacar a alguien que no corresponde (por ejemplo, alguien de afuera que entró con una foto del QR). Lo que pidió queda en la cuenta. Los clientes sólo pueden sacar a quien todavía no pidió nada.',
      'Si un cliente toca <strong>No lo conozco</strong> sobre alguien que se sumó a su mesa, suena <strong>Mesa 5: no conocen a Juan</strong>. Tocá <strong>Ver mesa</strong> y, si no es del grupo, sacalo con <strong>quitar de la mesa</strong>.',
      'Cuando cocina avisa <strong>listo para llevar</strong>, tocá <strong>👍 Ya lo llevo</strong>. Si justo estás ocupado, cerralo con <strong>✕</strong>: vuelve en un minuto y medio para que el plato no se enfríe. Si hay varios platos listos, es <strong>un solo aviso</strong> con las mesas: tocá <strong>Ver lista</strong>.',
      'Cuando la cocina o la barra marca algo <strong>Listo</strong>, suena el aviso y aparece <strong>🍽️ Mesa 5: listo para llevar</strong>. Llevalo y tocá <strong>👍 Ya lo llevo</strong>: queda como entregado y la cocina no tiene que marcarlo. Si la mesa tiene mozo asignado, el aviso le llega sólo a ese mozo.',
      '¿Se quieren cambiar de mesa (les da el sol, hace frío afuera)? Tocá la mesa, <strong>⋯ Más opciones</strong>, <strong>🔀 Cambiar de mesa</strong>, elegí una libre y confirmá. Se pasa todo: pedidos, pagos y personas; la cocina entrega en la mesa nueva y la vieja queda libre. Si no habías puesto <strong>Personas para hoy</strong>, el tope pasa a ser los lugares de la mesa nueva.',
      'Cuando un cliente paga desde su celular, suena y arriba aparece <strong>💳 Mesa 5: pagaron $…</strong>, con lo que falta o <strong>Todo pagado</strong>. No tapa la pantalla: tocá <strong>Ver</strong> para abrir la mesa o <strong>✕</strong> para cerrarlo. Si la mesa tiene mozo asignado, de los mozos le llega sólo a ese.',
      'Para cobrar, usá <strong>Caja</strong>. Si pagan apenas piden y se quedan comiendo, la mesa sigue abierta con <strong>✅ Pagado</strong>: pueden pedir algo más y se suma a la cuenta.',
      'Cuando se van, tocá la mesa y <strong>✅ Liberar mesa</strong>: queda libre para el próximo. Si todavía queda algo en la cocina, listo sin entregar o sin mandar, te pregunta antes. Si te olvidás, se libera sola después de un rato sin movimiento (nunca con algo en cocina). <strong>Cerrar mesa</strong> (en ⋯ Más opciones) sirve para las mesas sin consumo. Si una mesa quedó colgada, el encargado puede usar <strong>Cierre forzado</strong> (también en ⋯ Más opciones).',
      '<strong>🙋 Mesa 5: primer pedido por QR</strong>: el primer pedido de una mesa que abrió el cliente con el QR no va a la cocina hasta que lo confirmes (así nadie pide desde su casa con una foto del QR). Este aviso sí se abre en el medio de la pantalla, porque hay alguien esperando, y sólo a quien puede confirmarlo. Mirá la mesa: si hay gente sentada, tocá <strong>✅ Sí, están</strong> y el pedido sale a la cocina; los que siguen van directo. Si no hay nadie, <strong>❌ No hay nadie</strong>: se cancela y la mesa se cierra. El aviso dice <strong>qué pidió cada uno</strong>, para que veas si tiene sentido. Si el pedido lo cargás vos, va directo. Si el local eligió <strong>Confirmar cada persona nueva</strong>, también suena cuando alguien se suma después a una mesa ya confirmada: <strong>✅ Son de la mesa</strong> lo manda; <strong>❌ No es de la mesa</strong> (al lado de su nombre) cancela lo suyo y lo saca, y la mesa sigue igual.',
      '<strong>🔗 Juntar mesas</strong> (un grupo grande en la 3 y la 4): tocá la mesa que ya está abierta, <strong>⋯ Más opciones</strong>, <strong>🔗 Juntar con mesa…</strong> y elegí la otra. El QR de las dos entra a la <strong>misma cuenta</strong> y los lugares se suman; la tarjeta dice <strong>Mesa 3 + 4</strong> y la otra <strong>🔗 con la 3</strong>. Al liberar la mesa, se liberan las dos. <strong>✂️ Separar</strong> la vuelve independiente (los que ya estaban siguen en la cuenta).',
      '<strong>👥 3 de 4 personas</strong>: por QR entran como mucho los <strong>lugares</strong> de la mesa. Si llega uno más, su celular espera y suena <strong>Mesa 5 completa: alguien quiere sumarse</strong>. Si es del grupo, tocá <strong>+ Sumar 1 lugar</strong> y entra solo. ¿Viene un grupo grande? Tocá la mesa, <strong>Personas para hoy…</strong>, poné por ejemplo 15 y <strong>Guardar</strong>: vale hasta que se libere la mesa. Vos siempre podés anotar gente sin tope.',
      '<strong>⚠ Cuenta colgada</strong>: la mesa tiene algo sin cobrar y nadie la movió en horas. Si alguien escanea el QR, suena <strong>Mesa 5: alguien quiere entrar</strong> y su celular espera. Tocá <strong>👉 Ver la mesa</strong>, andá a la mesa y elegí quién está sentado: <strong>👥 Los mismos, siguen consumiendo</strong> (entran a la misma cuenta) o <strong>🆕 Gente nueva</strong>: primero cerrá la cuenta anterior (si la pagaron, cobrala en Caja y liberá la mesa; si se fueron sin pagar o era una prueba, <strong>Cierre forzado</strong>). En cuanto elegís, el celular del cliente entra solo.',
    ],
    tip: 'Si los clientes escanean el QR después, entran a la misma mesa y ven lo que cargaste.',
  },
  'staff-mostrador': {
    title: '¿Cómo se usa Mostrador?',
    steps: [
      'Tocá <strong>Nuevo pedido</strong> y agregá los productos del menú.',
      'Si tiene un código de promoción, escribilo y tocá <strong>Aplicar</strong>. Si le das un buzzer, escribí su código y tocá <strong>Entregar dispositivo</strong>.',
      'Tocá <strong>Confirmar y enviar a cocina</strong>.',
      'Cobrá: <strong>💵 Efectivo</strong> (escribí con cuánto paga y te dice el vuelto) o <strong>📱 Mercado Pago</strong> (el cliente escanea el QR con su celular; se marca solo cuando paga). Si no ves Mercado Pago, este local no tiene habilitado el cobro online.',
      'Los pedidos sin cobrar quedan en <strong>Por cobrar</strong>: tocá uno para retomarlo.',
    ],
    tip: 'Si el cliente escaneó el QR pero termina pagando en efectivo y después igual paga el QR, el sistema lo deja como devolución pendiente en Caja → Conciliación.',
  },
  'staff-cocina': {
    title: '¿Cómo se usa Cocina?',
    steps: [
      'Arriba aparece <strong>Listo, esperando mozo</strong>: lo que ya terminaste y nadie llevó, con la mesa, hace cuánto y el mozo. Se pone en rojo a los 7 minutos.',
      'Cada tarjeta es un pedido para preparar: dice la mesa (o "Mostrador") y hace cuántos minutos llegó. Los nuevos aparecen solos.',
      'El <strong>número de Cocina</strong> en el menú son los pedidos sin empezar de <strong>todas</strong> las estaciones, aunque acá veas sólo la tuya.',
      'Al empezarlo tocá <strong>Empezar</strong>; cuando está hecho, <strong>Marcar listo</strong>.',
      'Al marcar listo, al mozo de la mesa le llega el aviso "listo para llevar". Cuando lo lleva y toca <strong>Ya lo llevo</strong>, la tarjeta desaparece sola. Si lo entregás vos (o es de mostrador), tocá <strong>Entregar</strong>.',
      'Si además atendés el salón, acá los avisos salen <strong>de a uno, en una tira chica</strong> arriba, sin tapar los pedidos. Si hay que contestar algo (por ejemplo, el primer pedido por QR), tocá <strong>Responder</strong>. Todo lo que falta hacer está en la campanita <strong>🔔</strong>.',
      'Elegí arriba tu estación (Cocina, Barra…): la tablet la recuerda. Cada botón da un solo paso aunque lo toques dos veces.',
    ],
    tip: 'El cliente ve en su celular cuando su pedido pasa a "Preparando" y "Listo".',
  },

  // ---------------------------------------------------------------- administración
  'admin-inicio': {
    title: '¿Por dónde empiezo?',
    steps: [
      'Primera vez: cargá tus <strong>Sucursales</strong>, después el <strong>Menú</strong> (menú → categorías → productos con precio) y las <strong>Mesas</strong> (cada una trae su QR para imprimir).',
      'Invitá a tu equipo en <strong>Personal</strong> y dale a cada uno su rol (mozo, cocina, encargado…).',
      'Para cobrar en efectivo, abrí una caja en <strong>Cajas</strong> al empezar el turno.',
      'Para trabajar en el día a día, usá los accesos de abajo o la sección <strong>Trabajo</strong> del menú: Salón, Cocina y Mostrador. Sólo ves lo que tu rol puede abrir.',
      'Los <strong>números del menú</strong> dicen cuánto falta hacer en la sucursal que estás viendo: mesas que te necesitan (Salón), platos listos sin llevar (Para entregar), pedidos sin empezar (Cocina), mesas que piden la cuenta y casos de Conciliación (Caja) y pedidos demorados (Pedidos). Se ponen <strong>rojos</strong> si algo está demorado y bajan solos cuando alguien lo resuelve. En el celular, el botón <strong>☰</strong> muestra el total.',
      'La campanita <strong>🔔</strong> junta todo eso en una lista, un renglón por mesa y lo demorado primero, con un botón que te lleva a resolverlo. Sirve sobre todo cuando hay poca gente trabajando.',
      'Tu equipo no pasa por acá: al entrar, el mozo va directo al Salón, la cocina a Cocina y el cajero al Mostrador.',
      'Si aparece <strong>📡 No hay conexión con el servidor</strong>, esperá un momento y tocá <strong>🔄 Reintentar</strong> (el servidor gratis a veces tarda en despertar). Si sigue sin andar, reiniciá el servicio en Render (Manual Deploy → Restart service).',
      'Con una sola sucursal no vas a ver el selector de sucursal: todo trabaja sobre esa. Con varias, cada pantalla arranca en la última que elegiste.',
    ],
  },
  'admin-sucursales': {
    title: '¿Cómo se cargan las sucursales?',
    steps: [
      'Escribí un <strong>código</strong> corto (sin espacios, p. ej. "centro"; aparece en el link del menú) y el <strong>nombre</strong>.',
      'Tocá <strong>Agregar</strong>. Cada sucursal tiene sus mesas, su stock y sus cajas.',
    ],
  },
  'admin-menu': {
    title: '¿Cómo se arma el menú?',
    steps: [
      'Creá un <strong>menú</strong> (p. ej. "Principal") y tocalo.',
      'Adentro creá las <strong>categorías</strong> (Cafetería, Panadería…). La que está pintada es la elegida: abajo ves sus productos. Al crear una nueva, queda elegida y vacía.',
      'Tocá <strong>+ Agregar producto</strong>: se abre un panel con nombre, precio, categoría, descripción, <strong>foto</strong> y stock. Completá lo que quieras y tocá <strong>Guardar producto</strong>.',
      'El <strong>código</strong> se arma solo con el nombre. Si tu local ya usa sus propios códigos, escribilo en <strong>Más opciones</strong> (o cambialo al editar el producto, mejor con el local cerrado). Dos productos no pueden tener el mismo código; el de uno que eliminaste se puede volver a usar.',
      'Para cambiar el <strong>nombre</strong> o el <strong>precio</strong> de un producto, tocá su nombre (o <strong>editar</strong>), cambialo y tocá <strong>Guardar</strong>. Para sacarlo del menú, <strong>🗑 Eliminar producto</strong> (o destildá "Mostrar en el menú" si sólo querés ocultarlo un tiempo).',
      'La <strong>descripción</strong> es opcional: en <strong>editar</strong> escribila (por ejemplo "Con leche espumada") o borrala, y tocá <strong>Guardar</strong>. El cliente ve el comienzo debajo del nombre y, si toca el producto, la lee completa. Si el producto tiene foto, la descripción también se usa como texto de la foto para quien no ve bien; si no hay descripción, se usa el nombre.',
      'Si un producto quedó en la categoría equivocada, en <strong>editar</strong> elegí otra <strong>Categoría</strong> y tocá <strong>Guardar</strong>: pasa a la nueva sin perder sus ventas ni cambiar su precio. Lo ya enviado a la cocina o barra no cambia; lo que se envíe desde ahora va a la de la categoría nueva. En Analítica, lo vendido antes sigue en la categoría de antes.',
      'Si un producto tiene cantidad limitada, cargá la <strong>Cantidad disponible</strong> y desde cuánto avisar. Cuando se termina, el cliente lo ve como "No disponible".',
    ],
    tip: 'El buscador encuentra el producto en todo el menú mientras escribís, sin importar la categoría ni las tildes ("cafe" encuentra "Café"). Al lado del nombre te dice en qué categoría está.',
  },
  'admin-pedidos': {
    title: '¿Cómo veo los pedidos de hoy?',
    steps: [
      'Acá están <strong>todos los pedidos de hoy</strong>, de mesas y de mostrador, en tres pestañas: <strong>Ahora</strong> (lo que se está pidiendo, preparando o está listo para llevar), <strong>Falta cobrar</strong> (ya entregado, sin cobrar) y <strong>Terminados</strong> (cobrado o cancelado). El número dice cuántas mesas hay.',
      'Cada tarjeta es <strong>una mesa</strong> con todos sus pedidos y lo que suma; abajo dice en qué está cada pedido (🍳 Preparando, 🍽️ Listo…). <strong>⏳ Espera que el mozo confirme</strong> es un pedido por QR que todavía no fue a la cocina. En <strong>Falta cobrar</strong>, el monto de una mesa es lo que <strong>falta de la cuenta entera</strong>, descontado lo que ya pagaron. Lo que más espera va arriba: con borde <strong>amarillo</strong> si espera hace rato y <strong>rojo</strong> si ya es mucho.',
      'Con <strong>🔎 Ver</strong> podés mirar sólo mesas, sólo mostrador o los de un mozo.',
      'Tocá una mesa para ver qué pidió cada uno, cuánto <strong>falta cobrar</strong> (en grande) y quién lo entregó. Es para mirar: si tenés que corregir algo (cancelar, quitar o agregar), tocá <strong>✏️ Corregir algo de esta mesa</strong>.',
      'Cuando llega el aviso de un pedido nuevo, <strong>Ver pedidos</strong> te trae acá. La lista se actualiza sola.',
    ],
  },
  'staff-entregar': {
    title: '¿Cómo funciona «Para entregar»?',
    steps: [
      'Acá está todo lo que la cocina o la barra marcó <strong>listo</strong> y todavía no se llevó: de las mesas y del mostrador. Lo más viejo arriba: verde (recién), amarillo (más de 3 min) y rojo (más de 7 min).',
      'Cada fila dice la mesa, qué es, de qué estación salió y qué <strong>mozo</strong> la atiende. Si dice <strong>Sin mozo</strong> en rojo, nadie la tiene asignada.',
      'Cuando lo llevás, tocá <strong>👍 Ya lo llevo</strong>: sale de la lista para todos. Si la mesa es de otro mozo, podés llevarlo vos pasados 3 minutos de listo. Si la mesa no tiene mozo, tocá <strong>Tomo yo</strong> y queda a tu nombre.',
      'Cuando un pedido de <strong>mostrador</strong> está listo, a quien atiende el mostrador le suena y ve arriba <strong>🍽️ Mostrador #…: listo para entregar</strong>. Suena cuando está <strong>todo</strong> el pedido, y si hay varios es un solo aviso con la cantidad. El número es el mismo que ves en Mostrador. Lo de mostrador lo pueden marcar entregado los mozos, la caja y la cocina (el local puede limitarlo a cocina y encargado).',
      'Arriba elegís qué ver: <strong>Todo</strong>, <strong>Mesas</strong>, <strong>Mostrador</strong>, <strong>Mías</strong> o <strong>un mozo</strong> en particular.',
      'El aviso con sonido le llega primero al mozo de la mesa; si en 3 minutos nadie lo llevó, le suena a todos. Si cerrás el aviso, el pedido igual sigue acá: no se pierde.',
      'El encargado y el dueño pueden <strong>Cambiar mozo</strong> de una mesa. (El local puede permitir que los mozos también se pasen mesas.)',
      'Abajo, en <strong>Entregados hoy</strong>, ves qué se llevó, a qué hora y quién lo llevó. En el detalle de cada mesa también dice «Entregado 21:40 · Juan». En Mesas, cada mesa con algo listo muestra <strong>🍽️ N listos</strong>, y en Cocina aparece arriba <strong>Listo, esperando mozo</strong>.',
    ],
  },
  'admin-mesas': {
    title: '¿Cómo se configuran las mesas?',
    steps: [
      'En el detalle de una mesa abierta, cada pedido entregado dice <strong>Entregado</strong>, la hora y quién lo llevó.',
      'Al abrir una mesa ocupada ves lo que pidió cada cliente. <strong>quitar de la mesa</strong> saca a alguien que no corresponde (por ejemplo, alguien que entró con una foto del QR); lo que pidió queda en la cuenta.',
      'Si tenés más de una sucursal, elegila arriba. Agregá cada mesa con su <strong>código</strong> (el número que ve el cliente) y los <strong>lugares</strong>. Los lugares son también <strong>cuántas personas pueden entrar por QR</strong> (así nadie de afuera llena la mesa): cambialos cuando quieras en la columna <strong>Lugares</strong>. Para un grupo grande, el mozo los sube sólo por ese día desde Salón (<strong>Personas para hoy…</strong>).',
      'Tocá <strong>Imprimir para la mesa</strong> para sacar el QR. El cliente lo escanea y pide desde su celular.',
      'Si un QR se filtró o lo quieren cambiar, tocá <strong>Rotar</strong>: el viejo deja de andar y hay que imprimir el nuevo.',
      'En <strong>Mesas abiertas</strong> ves las que están en uso, y se actualiza sola: si pagan o piden algo, lo ves sin recargar. <strong>Cerrar</strong> pide que estén pagadas; <strong>Cierre forzado</strong> cierra igual y pide un motivo.',
    ],
  },
  'admin-stock': {
    title: '¿Cómo se lleva el stock?',
    steps: [
      'En <strong>Productos</strong> ves cuánto queda de cada producto que controla stock (por ejemplo, medialunas): dice <strong>Agotado</strong> o <strong>Queda poco</strong> cuando corresponde.',
      '¿Llegó mercadería? Escribí la <strong>Cantidad nueva</strong> (lo que hay ahora, no lo que llegó) y tocá <strong>Guardar</strong>. Si estaba agotado, vuelve a aparecer en el menú.',
      'Para que un producto controle stock, andá a <strong>Menú</strong>, tocá el producto y marcá <strong>Controlar stock</strong>.',
      'Si usás recetas: en <strong>Ingredientes</strong> cargás los insumos con su nombre y unidad (el código es opcional, en <strong>Más opciones</strong>), y al vender se descuentan solos. Si tenés más de una sucursal, elegila arriba. Para corregir un ingrediente, elegilo, escribí el <strong>nuevo total</strong> y el motivo, y tocá <strong>Ajustar</strong>.',
      'En <strong>Últimos movimientos</strong> ves quién cambió qué y por qué.',
    ],
  },
  'admin-caja': {
    title: '¿Cómo se cobra?',
    steps: [
      'Al empezar el turno, abrí una caja en <strong>Cajas</strong> con el cambio inicial. Sin caja abierta no se puede cobrar en efectivo.',
      'Elegí la mesa en <strong>Mesas abiertas</strong>: vas a ver el total, lo pagado y lo que falta. Las que dicen <strong>🧾 Pide la cuenta</strong> van primero. El <strong>número de Caja</strong> en el menú suma esas mesas y los casos de <strong>Conciliación</strong>.',
      'Si la mesa tiene un pedido <strong>✏️ sin mandar</strong> a la cocina, aparece un aviso: ese pedido <strong>no entra en el cobro</strong>. Si lo quieren, mandalo primero desde Salón; si cobrás igual y lo mandan después, la mesa vuelve a «falta pagar». Lo que está <strong>🍳 en la cocina</strong> sí entra en el total.',
      'Caja <strong>se actualiza sola</strong> (<strong>● en vivo</strong>). Cuando un cliente paga desde su celular, suena y arriba aparece <strong>💳 Mesa 5: pagaron $…</strong>; tocá <strong>Ver</strong> para abrir esa mesa. Si pagaron de más, el aviso sale con <strong>⚠</strong> y te manda a Conciliación. Si Mercado Pago informa <strong>otro monto</strong> del que se pidió, dice <strong>pago para revisar</strong>: no se suma a la cuenta hasta que alguien lo mire.',
      'Antes de cobrar en <strong>efectivo</strong>, el sistema le pregunta a Mercado Pago si el cliente ya pagó. Si ya pagó, frena el cobro, lo acredita y te muestra cuánto falta ahora: <strong>no recibas la plata hasta mirar ese monto</strong>.',
      'Si estás cobrando en efectivo y la cuenta cambia (pagaron por Mercado Pago o pidieron algo más), Caja te avisa y te muestra el <strong>nuevo monto</strong> antes de recibir la plata.',
      'Cobrá toda la mesa, a cada persona por separado, o dividí en partes iguales. Si te entregan de más, el sistema te calcula el vuelto.',
      'En la lista de pagos, la columna <strong>Cobró</strong> dice quién cobró cada uno (o "El cliente (online)" si pagó desde su celular).',
      'Cada cobro en efectivo se suma a la caja abierta; al cerrarla, el sistema compara lo contado con lo esperado.',
      'En <strong>Historial de pagos</strong> ves todos los cobros.',
      'En <strong>Conciliación</strong> está lo que quedó <strong>para resolver</strong>, con el número de casos en el botón. Cada caso dice qué pasó y qué conviene hacer. Usá los filtros <strong>Para devolver</strong>, <strong>Falta cobrar</strong> y <strong>Para verificar</strong>, o buscá por mesa o monto.',
      'Para sacar un caso de la lista tocá lo que pasó: <strong>No se pudo cobrar</strong>, <strong>El cliente no lo reclamó</strong>, <strong>Se lo cambiamos por otra cosa</strong> o <strong>Era una prueba</strong>. Queda en <strong>Resueltos</strong> con quién lo hizo y cuándo, y desde ahí se puede <strong>volver a la lista</strong>. Estos botones solo ordenan la lista: <strong>no mueven plata ni cambian las ventas</strong>. Lo pueden hacer el dueño, el administrador y el encargado.',
      '<strong>¿Pagaron de más y la mesa todavía debe?</strong> No cobres de nuevo. En Conciliación tocá <strong>Usar para lo que falta</strong>: lo que sobró se descuenta de la cuenta de <strong>esa misma mesa</strong>. Antes de confirmar te muestra cuánto se usa, si la mesa queda pagada y si sigue sobrando algo. La <strong>caja no cambia</strong>, porque esa plata ya había entrado, y <strong>no se puede deshacer</strong>. Solo aparece con la mesa abierta. Si vas a cobrar una mesa así, Caja te avisa con <strong>⚠ Antes de cobrar</strong>.',
      '<strong>¿Cancelaste o cambiaste un pedido ya pagado y otra persona de la mesa todavía debe?</strong> Esa plata <strong>no le paga la cuenta a los demás</strong>: queda en Conciliación, <strong>Para devolver</strong>, con el nombre de quien hizo el pedido. Devolvésela a quien pagó y anotalo. Usala para lo que falta sólo si esa persona está de acuerdo.',
      '<strong>Devolver plata que sobró</strong>: primero dásela al cliente (en efectivo, desde Mercado Pago o por transferencia) y después, en Conciliación, tocá <strong>Ya devolví la plata</strong>. El sistema <strong>no la devuelve por vos</strong>: anota cómo, cuánto y a quién. Si fue en efectivo, la descuenta de la caja que elijas. Antes de guardar te muestra un resumen, porque <strong>no se puede deshacer</strong>. Si aparece un aviso <strong>⚠</strong> (ya se anotó una devolución, Mercado Pago ya la devolvió) o el caso dice <strong>Para verificar</strong>, <strong>leelo antes de dar plata</strong>. Queda en <strong>Resueltos</strong>, por si hay un reclamo. Lo puede hacer quien tenga permiso para devolver, también el cajero.',
      '¿Hay muchas pruebas? Tocá <strong>Elegir varios</strong>, después <strong>Elegir todos</strong> y archivalas juntas.',
      'Los pagos de Mercado Pago <strong>se verifican solos</strong> a los pocos segundos. <strong>¿Un cliente dice que pagó y no figura?</strong> En el historial buscá su pago de Mercado Pago y tocá <strong>Verificar pago</strong>, aunque diga Rechazado, Vencido o Cancelado: si al final se pagó, se suma a la mesa.',
      '<strong>Devolver un pago de Mercado Pago</strong>: devolvé la plata desde tu cuenta de Mercado Pago y después, en el historial, tocá <strong>Registrar devolución hecha por fuera</strong> (monto, motivo y, si querés, el número de operación). El sistema solo la anota, no mueve plata. Si es plata que <strong>sobró</strong>, no va por acá: se anota en Conciliación. El efectivo se devuelve con <strong>Devolver</strong>, como siempre.',
    ],
    tip: 'Los pedidos de mostrador se cobran desde Mostrador, no desde acá.',
  },
  'admin-cajas': {
    title: '¿Cómo se usan las cajas?',
    steps: [
      'Creá una caja por cada cajón de efectivo: <strong>+ Nueva caja</strong> y su nombre (ej. "Caja principal"). El código se arma solo.',
      'Al empezar el turno, en la tarjeta de la caja tocá <strong>Abrir caja</strong>, poné con cuánto cambio arranca y tocá <strong>Abrir caja</strong> otra vez.',
      'Cada caja abierta muestra cuánta plata tiene ahora, desde cuándo y quién la abrió. Tocá <strong>Ver caja</strong> para ver sus movimientos y quién hizo cada uno.',
      'Si ponés o sacás plata fuera de una venta, tocá <strong>➕ Entra plata</strong> o <strong>➖ Sale plata</strong>, poné el monto y tocá el motivo (ej. "Pago a proveedor"). El motivo es obligatorio.',
      'Al terminar el turno tocá <strong>Cerrar caja</strong>, contá el efectivo del cajón, escribí cuánto hay y tocá <strong>Seguir</strong>. Te muestra si está justo, si sobra o si falta, y recién ahí confirmás con <strong>Sí, cerrar la caja</strong>.',
    ],
  },
  'admin-clientes': {
    title: '¿Cómo se usan los clientes?',
    steps: [
      'Buscá por nombre, teléfono o email, o creá uno con <strong>Nuevo cliente</strong>.',
      'Tocá un cliente para ver y editar sus datos, anotar preferencias (p. ej. "bebida: leche de almendras") y ver su historial de pedidos.',
      'En <strong>Fidelización</strong> podés sumar, canjear o ajustar puntos, siempre con un motivo.',
    ],
  },
  'admin-promociones': {
    title: '¿Cómo se crea una promoción?',
    steps: [
      'En <strong>Nueva promoción</strong> poné un código (el que dice el cliente), un nombre, y si es % de descuento o un monto fijo.',
      'Tocá <strong>Crear</strong> y después tocala en la lista.',
      'Agregá condiciones si querés (monto mínimo, días, horario…). Sin condiciones, vale siempre que se use el código.',
      'Para cortarla sin borrarla, tocá <strong>Pausar</strong>. En Mostrador se aplica escribiendo el código.',
    ],
  },
  'admin-dispositivos': {
    title: '¿Para qué son los dispositivos?',
    steps: [
      'Son los buzzers o carteles con número que se le dan al cliente de mostrador para avisarle cuando su pedido está listo.',
      'Registrá cada uno con su código (p. ej. "B1").',
      'Se entregan desde Mostrador. Si uno se rompe o se pierde, tocá <strong>Pausar</strong> para que nadie lo entregue.',
    ],
  },
  'admin-analitica': {
    title: '¿Qué muestra Analítica?',
    steps: [
      'Tocá el período: <strong>Hoy</strong>, <strong>Ayer</strong>, <strong>Esta semana</strong>, <strong>Este mes</strong> o <strong>Mes pasado</strong>. Para otras fechas, <strong>Elegir fechas</strong>. Si tenés más de una sucursal, elegila arriba.',
      'Arriba ves lo vendido, la cantidad de pedidos, el ticket promedio, descuentos, devoluciones, clientes y minutos de preparación.',
      'En <strong>Reporte de ventas</strong> tocá cómo querés verlas: por <strong>Productos</strong>, <strong>Categorías</strong>, <strong>Mozos</strong>, <strong>Mesas</strong>, <strong>Horarios</strong>, <strong>Días de la semana</strong> o <strong>Cada día</strong>. El % dice cuánto representa cada fila.',
      '<strong>📥 Bajar para Excel</strong> guarda la tabla en un archivo que abre Excel. <strong>🖨️ Imprimir / Guardar PDF</strong> abre la impresión: para PDF elegí "Guardar como PDF". Se hace desde la computadora.',
      'Cuenta como venta el pedido <strong>cobrado y no cancelado</strong>, en el día y la hora del local. Puede no coincidir con el cierre de caja: la caja cuenta el efectivo que entró, y lo cobrado y después cancelado se revisa en <strong>Conciliación</strong>.',
      'Por producto y por categoría los importes son sin descontar promociones; el total de abajo ya las resta.',
    ],
  },
  'admin-comprobantes': {
    title: '¿Cómo se emiten comprobantes?',
    steps: [
      'Primero, en <strong>Configuración</strong>, cargá el CUIT y el punto de venta de la sucursal, y las alícuotas.',
      'Para emitir, escribí el número del pedido o de la mesa y tocá <strong>Emitir</strong>.',
      'En <strong>Emitidos</strong> ves los comprobantes ya hechos.',
    ],
  },
  'admin-personal': {
    title: '¿Cómo se suma al equipo?',
    steps: [
      'En <strong>Invitar a una persona</strong> poné su email, su nombre, el rol y la sucursal, y tocá <strong>Invitar</strong>.',
      'Te damos un link para que elija su contraseña: mandáselo por WhatsApp. Si usa Gmail, también puede entrar con <strong>Continuar con Google</strong>.',
      'Con <strong>Cambiar nombre</strong> le ponés cómo se llama: es el nombre que sale en Caja (<strong>Cobró</strong>) y en Mesas (<strong>Mozo</strong>). Sin nombre, sale el principio de su email.',
      'Para cambiarle tareas, usá <strong>Cambiar rol</strong>. Si deja de trabajar, <strong>Dar de baja</strong> (se puede reactivar).',
    ],
    tip: 'Cada rol ve sólo las pantallas que necesita: el mozo, Salón; cocina, Cocina; el encargado, casi todo.',
  },
  'admin-configuracion': {
    title: '¿Qué se configura acá?',
    steps: [
      'Elegí la sucursal. Cada opción explica qué hace; tocá <strong>Guardar</strong> después de cambiarla.',
      '<strong>El mozo puede cobrar</strong>: le habilita Caja a los mozos.',
      '<strong>Cierre automático</strong>: cuánto esperar para liberar las mesas sin consumo y marcar las que quedan con saldo.',
      '<strong>Primer pedido de una mesa abierta con el QR</strong> (el QR no cambia y con una foto se podía pedir desde afuera): <strong>Confirmar al abrir la mesa</strong> (recomendado: el mozo confirma el primer pedido de la mesa), <strong>Confirmar cada persona nueva</strong> (además, el de cada persona que se suma después; para mesas en la vereda o con el QR a la vista) o <strong>Libre</strong> (todo directo). Se elige por sucursal.',
      '<strong>Cuando la mesa queda paga</strong>: elegí <strong>Dejarla abierta</strong> (recomendado: si pagan apenas piden, pueden quedarse y pedir algo más; el mozo toca <strong>Liberar mesa</strong> cuando se van) o <strong>Cerrarla al instante</strong> (para locales donde se paga y se va). Abajo, cuántos minutos sin movimiento esperar para liberarla sola si nadie la libera.',
      '<strong>Pago de Mercado Pago sin terminar</strong>: si el cliente abre el pago y no lo completa, a los 30 minutos (o lo que pongas) vence y la mesa se puede cobrar de otra forma. Si igual lo paga después, queda registrado.',
      '<strong>Devolver por Mercado Pago</strong> desde el sistema viene apagado por seguridad. Si lo activás, en Cobros aparece también <strong>Devolver por Mercado Pago</strong>. Vale para tu empresa, o solo para la sucursal elegida arriba.',
      '<strong>Cliente sin usar la mesa</strong>: pasados esos minutos (45 si no lo cambiás) tiene que volver a entrar para seguir pidiendo; así el que se fue no sigue sumando a la cuenta. Mirar y pagar no se frenan.',
      '<strong>Link de 📤 Invitar</strong>: cuántos minutos dura el link que comparten los clientes (60 si no lo cambiás). Igual deja de servir apenas se cierra la mesa.',
    ],
  },
  'platform-empresas': {
    title: '¿Cómo se manejan las empresas?',
    steps: [
      'Para dar de alta un local nuevo, escribí el nombre y tocá <strong>Crear empresa</strong>.',
      'Para ver o editar sus datos, tocá <strong>Operar como esta</strong>: todas las pantallas pasan a mostrar esa empresa.',
      '<strong>Cobro online</strong>: de fábrica está en <strong>No</strong> y esa empresa cobra en caja. Hoy hay una sola cuenta de Mercado Pago para todo el sistema: si tocás <strong>Habilitar</strong>, lo que cobre esa empresa entra en <strong>tu</strong> cuenta. Habilitá solo la tuya.',
      'Al terminar, <strong>Dejar de operar como esta empresa</strong>.',
    ],
  },

  // ---------------------------------------------------------------- comensal
  'cliente-mesa': {
    title: '¿Cómo pido?',
    steps: [
      'Para entrar tocá <strong>👉 Empezar a pedir</strong>. Tu nombre es opcional: si no lo escribís, te anotamos como "Persona 1", "Persona 2"…',
      'Si ya hay gente en la mesa, al entrar te avisamos quiénes están y qué pidieron. Piden juntos: todo va a la misma cuenta de la mesa, pero en <strong>Mis pedidos</strong> ves sólo lo tuyo.',
      'Si se te cerró la página, volvé a escanear el código desde <strong>tu mismo celular</strong> (y el mismo navegador) y tocá <strong>Sí, soy yo</strong>: seguís con tu pedido. Desde otro celular entrás como persona nueva (por ejemplo "Ana 2") y podés cambiarte el nombre; así nadie puede tocar tu pedido usando tu nombre.',
      'En <strong>La mesa</strong> podés <strong>quitar</strong> a alguien que entró por error, mientras no haya pedido nada. Si ya pidió, pedile al mozo.',
      'Cuando alguien se suma a tu mesa vas a ver <strong>Se sumó Juan a la mesa</strong>. Si no es de tu grupo, tocá <strong>No lo conozco</strong>: le avisamos al mozo y él se ocupa.',
      'En el menú tocá <strong>+</strong> en lo que quieras (o <strong>Elegir</strong> si tiene tamaños). Tocá el producto para ver de qué es y su foto, si tiene. Para buscar, escribí en <strong>🔎 Buscar</strong>: encuentra por nombre o por lo que tiene (por ejemplo "nueces").',
      'Abajo siempre ves en qué punto estás: <strong>Tocá + en lo que quieras</strong>, tu pedido, <strong>👨‍🍳 Preparando</strong>, <strong>🍽️ ¡Listo! Ya te lo traen</strong> y, cuando ya comiste, lo que falta pagar. <strong>🧾 Pedir la cuenta</strong> aparece cuando ya pediste algo.',
      'Si sos el primero en pedir en la mesa (o, en algunos locales, si te sumás a una mesa que ya estaba pidiendo), después de mandar vas a ver <strong>⏳ Le avisamos al mozo</strong>: él confirma que estás en la mesa y enseguida va a la cocina. No hace falta que hagas nada; lo que pidas después va directo.',
      'Al agregar algo, el botón muestra ✓ (y en muchos celulares vibra un poquito); al mandar el pedido también te avisa. Si querés que además suene, tocá <strong>🔕</strong> arriba (pasa a 🔔); para silenciarlo, tocalo de nuevo.',
      '¿Te cuesta leer? Tocá <strong>Aa</strong> arriba y toda la pantalla se agranda. Queda así en tu celular; para volver a la letra normal, tocá <strong>Aa</strong> otra vez.',
      '¿Necesitás algo? Tocá <strong>🙋 Llamar al mozo</strong> (arriba, debajo del número de mesa). Le llega un aviso y viene; mientras tanto vas a ver "Ya llamaste al mozo".',
      'Abajo aparece tu pedido con el total. Tocá <strong>Mandar pedido</strong>: ves lo que elegiste en grande, podés cambiar cantidades con + y −, y tocás <strong>✅ Sí, mandar a la cocina</strong>. Recién ahí va a la cocina. Aparece «Tu pedido ya está en la cocina» y se cierra solo en unos segundos (si la cocina ya empezó, dice «👨‍🍳 Ya lo están preparando»).',
      'En <strong>Mis pedidos</strong> ves cómo va la mesa: <strong>✅ ya pidió</strong>, <strong>⏳ está eligiendo</strong> o <strong>todavía nada</strong>. Para mandar lo tuyo tocá <strong>✅ Confirmar y enviar mi pedido</strong> (o <strong>Mandar pedido</strong> abajo). Lo de toda la mesa lo puede cerrar el mozo. Si el local manda todo junto, el botón dice <strong>Ya pedimos todo</strong> y te avisa si alguien todavía está eligiendo.',
      'Vas a ver cuando tu pedido está "Preparando" y "Listo". Podés pedir más cuando quieras.',
      'Para pagar, tocá <strong>💳 Pagar</strong> (abajo, o en la tarjeta «Falta pagar»): se abre un panel con <strong>Pagar mi parte</strong>, <strong>Pagar toda la mesa</strong> (con Mercado Pago) y <strong>🙋 Pedir la cuenta al mozo</strong>. Si el local no cobra online, vas a ver solo cuánto falta y <strong>🙋 Pedir la cuenta al mozo</strong>. Si volvés de Mercado Pago sin terminar, tocá <strong>💳 Pagar</strong> de nuevo. Para pagar en efectivo o con tarjeta, tocá <strong>🧾 Pedir la cuenta</strong>: le avisa al personal y vas a ver "Ya pediste la cuenta" y después "Ya vienen con la cuenta".',
      'Si pasa un rato sin que uses la mesa, para seguir pidiendo tocá <strong>Sigo en la mesa: volver a entrar</strong>. Pagar se puede siempre.',
      'Si el mozo los pasa a otra mesa, tu celular lo muestra arriba (🔀) y seguís con la misma cuenta. Si tenés que volver a entrar, escaneá el QR de la mesa nueva.',
      'Si ya pagaron todo y siguen en la mesa, vas a ver <strong>✅ Ya está todo pagado</strong>: si quieren algo más (un postre, un café), pídanlo igual y se suma a la cuenta.',
      'Cuando el mozo libera la mesa, la cuenta se cierra y el link deja de servir para pedir. Si querés algo más, tocá <strong>Pedir de nuevo en esta mesa</strong>: empieza una cuenta nueva.',
    ],
    tip: 'Con <strong>📤 Invitar</strong> compartís un link para que los demás pidan desde su celular. Ese link vale sólo para esta mesa de hoy: vence en un rato (lo dice el mensaje) o apenas se cierra la mesa. Quién está en la mesa y el modo de pedido están abajo de todo, en <strong>👥 La mesa</strong>.',
  },
  'cliente-menu': {
    title: '¿Cómo pido?',
    steps: [
      'Este es el menú del local, para mirar precios y fotos.',
      'Para pedir desde tu celular, escaneá el código QR de tu mesa. Si estás en el mostrador, pedile al personal.',
    ],
  },
  'cliente-seguimiento': {
    title: '¿Qué es esta pantalla?',
    steps: [
      'Acá ves cómo va tu pedido; se actualiza sola, no hace falta recargar.',
      'Cuando dice <strong>¡Listo para retirar!</strong>, acercate al mostrador.',
    ],
  },
};
