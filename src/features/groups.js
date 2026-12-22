// Groups: invite friends or share a join link, then send one slip to everybody in it.
//
// A feature module like waves.js: its methods are added to PostFaxService (service.js), so
// `this` is the service, and its routes are registered by createApp (api.js).
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { requireThat } from '../security.js';

const now = () => Date.now();
const pair = (a,b) => [a,b].sort();
const joinCode = () => randomBytes(12).toString('hex');

export const groupMethods = {
  async groupMember(tx,groupId,userId,state='member') {
    const row=await tx.one('SELECT g.*,m.state FROM friend_groups g JOIN friend_group_members m ON m.group_id=g.id WHERE g.id=$1 AND m.user_id=$2',[groupId,userId]);
    requireThat(row && (!state || row.state===state),404,'Groep niet gevonden.');
    return row;
  },
  async createGroup(userId,name,friendIds) {
    return this.db.tx(async tx=>{
      const id=randomUUID();
      await tx.query('INSERT INTO friend_groups(id,name,owner_id,code,created_at) VALUES($1,$2,$3,$4,$5)',[id,name,userId,joinCode(),now()]);
      await tx.query("INSERT INTO friend_group_members(group_id,user_id,state,created_at) VALUES($1,$2,'member',$3)",[id,userId,now()]);
      await this.inviteTx(tx,id,userId,friendIds);
      await this.audit(tx,userId,'group_create',id);
      return {id};
    });
  },
  // Only friends can be invited by name; for anyone else there is the join link.
  async inviteTx(tx,groupId,userId,friendIds) {
    for(const friend of new Set(friendIds)){
      const [a,b]=pair(userId,friend);
      requireThat(await tx.one("SELECT a FROM relationships WHERE a=$1 AND b=$2 AND state='accepted'",[a,b]),403,'Je kunt alleen vrienden uitnodigen. Deel met anderen de link.');
      const added=await tx.one("INSERT INTO friend_group_members(group_id,user_id,state,invited_by,created_at) VALUES($1,$2,'invited',$3,$4) ON CONFLICT DO NOTHING RETURNING user_id",[groupId,friend,userId,now()]);
      if(added)await this.notify(tx,friend,'group_invite');
    }
  },
  async groupByCode(tx,code) {
    const group=await tx.one('SELECT * FROM friend_groups WHERE code=$1',[String(code)]);
    requireThat(group,404,'Deze groepslink werkt niet meer. Vraag om een nieuwe.');
    return group;
  },
  async joinTx(tx,groupId,userId) {
    await tx.query("INSERT INTO friend_group_members(group_id,user_id,state,created_at) VALUES($1,$2,'member',$3) ON CONFLICT(group_id,user_id) DO UPDATE SET state='member'",[groupId,userId,now()]);
    await this.audit(tx,userId,'group_join',groupId);
  },
  async leaveTx(tx,group,userId) {
    await tx.query('DELETE FROM friend_group_members WHERE group_id=$1 AND user_id=$2',[group.id,userId]);
    if(group.owner_id!==userId)return;
    // The member who has been in it longest takes over; an empty group disappears.
    const next=await tx.one("SELECT user_id FROM friend_group_members WHERE group_id=$1 AND state='member' ORDER BY created_at,user_id LIMIT 1",[group.id]);
    if(next)await tx.query('UPDATE friend_groups SET owner_id=$2 WHERE id=$1',[group.id,next.user_id]);
    else await tx.query('DELETE FROM friend_groups WHERE id=$1',[group.id]);
  },
  // May this message be sent, or still be printed? Friends always; group members too, for
  // as long as neither blocked the other. Post already sent to a group stays deliverable
  // when someone leaves the group afterwards.
  async mayMail(tx,senderId,recipientId,groupId=null) {
    if(senderId===recipientId)return true;
    const [a,b]=pair(senderId,recipientId);
    const relation=await tx.one('SELECT state FROM relationships WHERE a=$1 AND b=$2',[a,b]);
    return relation?.state==='accepted' || (!!groupId && relation?.state!=='blocked');
  },
  // Everybody a send goes to, each person once: Map user id → {name, group, printer}.
  async audience(user,recipientIds,groupIds,only) {
    const people=new Map();
    if(recipientIds.length)for(const u of await this.db.rows('SELECT id,display_name FROM users WHERE id=ANY($1)',[recipientIds]))people.set(u.id,{name:u.display_name,group:null,printer:true});
    requireThat(recipientIds.every(id=>people.has(id)),404,'Gebruiker niet gevonden.');
    for(const id of groupIds){
      const group=await this.groupMember(this.db,id,user.id);
      const members=await this.db.rows(`SELECT u.id,u.display_name,(d.id IS NOT NULL) AS printer FROM friend_group_members m JOIN users u ON u.id=m.user_id
        LEFT JOIN devices d ON d.owner_id=u.id AND d.designated=TRUE
        WHERE m.group_id=$1 AND m.state='member' AND m.user_id<>$2
        AND NOT EXISTS (SELECT 1 FROM relationships r WHERE r.state='blocked' AND ((r.a=$2 AND r.b=u.id) OR (r.b=$2 AND r.a=u.id)))
        ORDER BY u.display_name`,[id,user.id]);
      for(const m of members){
        const known=people.get(m.id);
        if(!known)people.set(m.id,{name:m.display_name,group,printer:m.printer});
        else known.group??=group;
      }
    }
    if(only)for(const id of [...people.keys()])if(!only.includes(id))people.delete(id);
    return people;
  }
};

export function groupRoutes(app,{service,db,auth,asyncRoute,uuid,onlineSince}) {
  const name=z.string().trim().min(1,'Geef de groep een naam.').max(24,'Kies een kortere naam (hij moet op de bon passen).');
  const people=z.array(uuid).default([]);
  const groupsOf=async userId=>{
    const groups=await db.rows(`SELECT g.id,g.name,g.owner_id,g.code,g.created_at,m.state,i.display_name AS invited_by FROM friend_group_members m
      JOIN friend_groups g ON g.id=m.group_id LEFT JOIN users i ON i.id=m.invited_by WHERE m.user_id=$1 ORDER BY g.name,g.created_at`,[userId]);
    if(!groups.length)return [];
    const members=await db.rows(`SELECT m.group_id,m.state,u.id,u.username,u.display_name,u.avatar,(d.id IS NOT NULL) AS has_printer,coalesce(d.online AND d.state_at>$2,false) AS printer_online
      FROM friend_group_members m JOIN users u ON u.id=m.user_id LEFT JOIN devices d ON d.owner_id=u.id AND d.designated=TRUE
      WHERE m.group_id=ANY($1) ORDER BY m.state DESC,u.display_name`,[groups.map(g=>g.id),onlineSince()]);
    // Someone who is only invited does not get the join link.
    return groups.map(({code,...g})=>({...g,...(g.state==='member'?{code}:{}),members:members.filter(m=>m.group_id===g.id).map(({group_id,...m})=>m)}));
  };
  const route=(method,path,handler)=>app[method](path,auth,asyncRoute(async(req,res)=>{
    if(req.params.id)uuid.parse(req.params.id);
    res.json(await handler(req)||{ok:true});
  }));
  route('get','/api/groups',req=>groupsOf(req.user.id));
  route('post','/api/groups',req=>{const data=z.object({name,user_ids:people}).parse(req.body);return service.createGroup(req.user.id,data.name,data.user_ids);});
  // What the join page shows before you join.
  route('get','/api/groups/join/:code',async req=>{
    const group=await service.groupByCode(db,req.params.code);
    const members=await db.rows("SELECT u.id,u.display_name,u.username,u.avatar FROM friend_group_members m JOIN users u ON u.id=m.user_id WHERE m.group_id=$1 AND m.state='member' ORDER BY m.created_at",[group.id]);
    return {id:group.id,name:group.name,members,joined:members.some(m=>m.id===req.user.id)};
  });
  route('post','/api/groups/join/:code',req=>db.tx(async tx=>{const group=await service.groupByCode(tx,req.params.code);await service.joinTx(tx,group.id,req.user.id);return {id:group.id,name:group.name};}));
  route('post','/api/groups/:id/invite',req=>{const data=z.object({user_ids:z.array(uuid).min(1,'Kies wie je uitnodigt.')}).parse(req.body);return db.tx(async tx=>{await service.groupMember(tx,req.params.id,req.user.id);await service.inviteTx(tx,req.params.id,req.user.id,data.user_ids);});});
  route('post','/api/groups/:id/accept',req=>db.tx(async tx=>{await service.groupMember(tx,req.params.id,req.user.id,'invited');await service.joinTx(tx,req.params.id,req.user.id);}));
  // Leaving, or declining an invitation.
  route('post','/api/groups/:id/leave',req=>db.tx(async tx=>{const group=await service.groupMember(tx,req.params.id,req.user.id,null);await service.leaveTx(tx,group,req.user.id);await service.audit(tx,req.user.id,'group_leave',group.id);}));
  // The rest is for whoever runs the group.
  const manage=(path,handler)=>route('post',`/api/groups/:id/${path}`,req=>db.tx(async tx=>{
    const group=await service.groupMember(tx,req.params.id,req.user.id);
    requireThat(group.owner_id===req.user.id,403,'Alleen de beheerder van de groep kan dit.');
    await handler(tx,group,req);
    await service.audit(tx,req.user.id,`group_${path}`,group.id);
  }));
  const newLink=(tx,group)=>tx.query('UPDATE friend_groups SET code=$2 WHERE id=$1',[group.id,joinCode()]);
  manage('rename',(tx,group,req)=>tx.query('UPDATE friend_groups SET name=$2 WHERE id=$1',[group.id,z.object({name}).parse(req.body).name]));
  manage('link',newLink);
  manage('delete',(tx,group)=>tx.query('DELETE FROM friend_groups WHERE id=$1',[group.id]));
  manage('remove',async(tx,group,req)=>{
    const {user_id}=z.object({user_id:uuid}).parse(req.body);
    requireThat(user_id!==group.owner_id,400,'Verlaat de groep als je er zelf uit wilt.');
    await tx.query('DELETE FROM friend_group_members WHERE group_id=$1 AND user_id=$2',[group.id,user_id]);
    // Otherwise the old link would let them straight back in.
    await newLink(tx,group);
  });
  return {groupsOf};
}
